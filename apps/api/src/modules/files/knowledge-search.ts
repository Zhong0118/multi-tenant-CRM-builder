import { Prisma } from '@crm/database';
import type { FileItemDto, FileQueryDto, FileSearchHitDto } from './files.dto';
import { searchWords } from './lexical-index';

// A complete identifier is a single term. "HT-2026-003" must not match
// "HT-2026-0038". Only the validated ASCII identifier enters this pattern.
export function searchIdentifier(keyword: string) {
  // Check the whole input before the 32-term BM25 cap, including pasted
  // filenames (HT-2026-0038.pdf). Use the same boundaries as the SQL below.
  return keyword
    .toLowerCase()
    .split(/[^a-z0-9_/-]+/)
    .find((term) => /^(?=.*\d)[a-z0-9]+(?:[-_/][a-z0-9]+)+$/.test(term));
}

export function searchIntent(keyword: string) {
  const code = searchIdentifier(keyword);
  const position = (field: Prisma.Sql) =>
    code
      ? Prisma.sql`regexp_instr(lower(${field}), ${'(?<![a-z0-9_/-])' + code + '(?![a-z0-9_/-])'})`
      : Prisma.sql`strpos(lower(${field}), lower(${keyword}))`;
  return {
    terms: searchWords(keyword),
    position,
    literal: code ?? keyword,
    requireLiteral: Boolean(code),
  };
}

type Match = {
  item: FileItemDto;
  hit: FileSearchHitDto | null;
  passage: string | null;
};

function withExcerpt({ item, hit, passage }: Match): FileItemDto {
  if (!passage) return { ...item, excerpt: null };
  // Keep a narrow context around the first hit, even within a long paragraph.
  const lower = passage.toLowerCase();
  const positions =
    hit?.terms
      .map((word) => lower.indexOf(word.toLowerCase()))
      .filter((i) => i >= 0) ?? [];
  const first = positions.length ? Math.min(...positions) : 0;
  const start = Math.max(0, Array.from(passage.slice(0, first)).length - 40);
  return {
    ...item,
    excerpt: Array.from(passage)
      .slice(start, start + 260)
      .join(''),
    searchHit: hit,
  };
}

// "scoped" contains only current, authorized library versions. Derive both
// corpus statistics and postings from this set, before any scoring or LIMIT.
// One document in BM25 is one chunk; retain the best passage per source.
export function lexicalRanking(
  tenantId: string,
  visible: Prisma.Sql,
  query: FileQueryDto,
  intent: ReturnType<typeof searchIntent>,
) {
  const { terms, position, requireLiteral } = intent;
  const category = query.category?.trim();
  const scope = sourceScope(tenantId);
  return Prisma.sql`
    ${visible}, docs AS (
      SELECT s.*, (${position(Prisma.sql`s.title`)}>0 OR ${position(Prisma.sql`s.filename`)}>0) AS named
      FROM scoped s ${category ? Prisma.sql`WHERE knowledge->>'category'=${category}` : Prisma.empty}
    ), corpus AS (
      SELECT count(*) AS n, greatest(1,avg(c.token_count))::float8 AS avg_len
      FROM docs d JOIN file_search_chunks c ON ${scope}
    ), postings AS (
      SELECT c.source_id,c.start_at,c.token_count,t.word,(c.terms->>t.word)::int AS tf,
        count(*) OVER (PARTITION BY t.word) AS df
      FROM docs d JOIN file_search_chunks c ON ${scope}
      CROSS JOIN unnest(${terms}::text[]) t(word)
      WHERE c.terms ?| ${terms}::text[] AND c.terms ? t.word
    ), best AS (
      SELECT DISTINCT ON (p.source_id) p.source_id,p.start_at,
        array_agg(p.word ORDER BY p.word) AS words,
        sum(ln(1+(n-p.df+0.5)/(p.df+0.5)) * p.tf*2.2 /
          (p.tf+1.2*(0.25+0.75*p.token_count/avg_len))) AS score
      FROM postings p CROSS JOIN corpus
      GROUP BY p.source_id,p.start_at
      ORDER BY p.source_id,score DESC,p.start_at
    ), lexical AS (
      SELECT d.*,b.start_at,b.words,
        row_number() OVER (ORDER BY (d.literal_at>0 OR d.named) DESC,b.score DESC NULLS LAST,
          d."updatedAt" DESC,d.id DESC) AS rank
      FROM docs d LEFT JOIN best b ON b.source_id=d."versionId"
      WHERE d.literal_at>0 OR d.named ${requireLiteral ? Prisma.empty : Prisma.sql`OR b.source_id IS NOT NULL`}
    )`;
}

export function searchKnowledge(
  tx: Prisma.TransactionClient,
  tenantId: string,
  visible: Prisma.Sql,
  query: FileQueryDto,
  intent: ReturnType<typeof searchIntent>,
) {
  const lexical = lexicalRanking(tenantId, visible, query, intent);
  return rankedPage(
    tx,
    tenantId,
    query,
    Prisma.sql`${lexical}, ranked AS (SELECT * FROM lexical)`,
    intent.literal,
  );
}

function sourceScope(tenantId: string) {
  return Prisma.sql`c.tenant_id=${tenantId}::uuid AND c.source_id=d."versionId"
    AND (c.attachment_id IS NOT NULL)=(d.scope='RECORD')`;
}

// Both ranking strategies project the same source and passage coordinates.
// Keep excerpts, page offsets and the authorized source join identical.
export async function rankedPage(
  tx: Prisma.TransactionClient,
  tenantId: string,
  query: FileQueryDto,
  ranked: Prisma.Sql,
  literal = '',
) {
  const scope = sourceScope(tenantId);
  const [page] = await tx.$queryRaw<
    { total: number; categories: string[]; matches: Match[] }[]
  >(Prisma.sql`
    ${ranked}, selected AS (
      SELECT * FROM ranked ORDER BY rank LIMIT ${query.limit} OFFSET ${(query.page - 1) * query.limit}
    )
    SELECT (SELECT count(*)::int FROM ranked) AS total,
      ARRAY(SELECT DISTINCT knowledge->>'category' FROM scoped ORDER BY 1) AS categories,
      coalesce(jsonb_agg(jsonb_build_object(
        'item', to_jsonb(d)-ARRAY['named','rank','literal_at','start_at','words','entry_id'],
        'hit', CASE WHEN pos.start_at IS NOT NULL THEN jsonb_build_object(
           'page',pos.page,'paragraph',pos.paragraph,'heading',pos.heading,'location',pos.location,
           'start',CASE WHEN d.literal_at>0 THEN d.literal_at-1 ELSE pos.start_at END,
           'end',CASE WHEN d.literal_at>0 THEN d.literal_at-1+char_length(${literal}::text) ELSE pos.end_at END,
           'terms',CASE WHEN d.literal_at>0 THEN ARRAY[${literal}::text] ELSE d.words END
         ) END,
        'passage', CASE WHEN d.literal_at>0 THEN substring(coalesce(v.extracted_text,a.extracted_text) FROM d.literal_at-40 FOR 260)
                        WHEN pos.start_at IS NOT NULL THEN substring(coalesce(v.extracted_text,a.extracted_text) FROM pos.start_at+1 FOR pos.end_at-pos.start_at) END
      ) ORDER BY d.rank),'[]'::jsonb) AS matches
    FROM selected d
    LEFT JOIN LATERAL (
      SELECT c.start_at,c.end_at,c.page,c.paragraph,c.heading,c.location FROM file_search_chunks c
      WHERE ${scope} AND (CASE WHEN d.literal_at>0 THEN c.start_at<d.literal_at AND c.end_at>=d.literal_at
                                   ELSE c.start_at=d.start_at END)
      ORDER BY c.start_at DESC LIMIT 1
    ) pos ON true
    LEFT JOIN workspace_file_versions v ON d.scope<>'RECORD' AND v.tenant_id=${tenantId}::uuid
      AND v.file_id=d.id AND v.id=d."versionId"
    LEFT JOIN record_attachments a ON d.scope='RECORD' AND a.tenant_id=${tenantId}::uuid AND a.id=d.id
  `);
  return {
    total: page.total,
    categories: page.categories,
    items: page.matches.map(withExcerpt),
  };
}
