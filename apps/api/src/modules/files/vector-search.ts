import { Prisma } from '@crm/database';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import type { FileQueryDto } from './files.dto';
import { fileVisibility } from './file-visibility';
import { lexicalRanking, rankedPage } from './knowledge-search';

type Tx = Prisma.TransactionClient;

// Materialize the authorized sources, not the vectors. In hybrid mode the
// lexical and embedding ranks share the same set of versions and SQL snapshot.
async function candidates(
  tx: Tx,
  ctx: TenantContext,
  query: FileQueryDto,
  key: string,
  mode: 'semantic' | 'hybrid' = 'semantic',
) {
  const { visible, ranked } = await fileVisibility(
    tx,
    ctx,
    query,
    undefined,
    mode,
  );
  const category = query.category?.trim();
  const docs = ranked
    ? lexicalRanking(ctx.tenantId, visible, query, ranked)
    : Prisma.sql`${visible}, docs AS (
        SELECT * FROM scoped
        ${category ? Prisma.sql`WHERE knowledge->>'category'=${category}` : Prisma.empty}
      )`;
  const sql = Prisma.sql`${docs}, eligible AS MATERIALIZED (
    SELECT d.* FROM docs d JOIN file_vector_indexes i
      ON i.tenant_id=${ctx.tenantId}::uuid AND i.entry_id=d.entry_id AND i.source_id=d."versionId"
      AND i.model_key=${key} AND i.ready
  )`;
  return { sql, ranked };
}

export async function canSearchVectors(
  tx: Tx,
  ctx: TenantContext,
  query: FileQueryDto,
  key: string,
) {
  const { sql } = await candidates(tx, ctx, query, key);
  const [result] = await tx.$queryRaw<
    { available: boolean }[]
  >(Prisma.sql`${sql}
    SELECT EXISTS (SELECT FROM eligible) AS available`);
  return result.available;
}

// Weighted reciprocal rank fusion. Keep full literal hits first. A small
// constant and a short semantic window limit the effect of incidental shared
// words and distant neighbors (see test/evals/knowledge). No raw score mixing.
const hybridRanking = Prisma.sql`
  , neighbors AS (SELECT * FROM nearest WHERE rank <= 5),
  ranked AS (
    SELECT d.*,
      CASE WHEN l.start_at IS NOT NULL AND (n.rank IS NULL OR l.rank <= n.rank)
           THEN l.start_at ELSE n.start_at END AS start_at,
      CASE WHEN l.start_at IS NOT NULL AND (n.rank IS NULL OR l.rank <= n.rank)
           THEN l.words ELSE ARRAY[]::text[] END AS words,
      CASE WHEN l.rank IS NULL THEN 'semantic' WHEN n.rank IS NULL THEN 'keyword'
           ELSE 'both' END AS "matchSource",
      row_number() OVER (ORDER BY (d.literal_at>0 OR d.named) DESC,
        (coalesce(1.0/(1+l.rank),0)+coalesce(2.0/(1+n.rank),0)) DESC,
        n.rank NULLS LAST, l.rank NULLS LAST) AS rank
    FROM docs d LEFT JOIN lexical l ON l.entry_id=d.entry_id
      LEFT JOIN neighbors n ON n.entry_id=d.entry_id
    WHERE (l.rank IS NOT NULL OR n.rank IS NOT NULL) AND EXISTS (SELECT FROM neighbors)
  )`;

export async function searchVectors(
  tx: Tx,
  ctx: TenantContext,
  query: FileQueryDto,
  key: string,
  embedding: number[],
  mode: 'semantic' | 'hybrid' = 'semantic',
) {
  const { sql, ranked } = await candidates(tx, ctx, query, key, mode);
  const nearest = Prisma.sql`${sql}, nearest AS (
    SELECT d.entry_id, b.start_at,
      row_number() OVER (ORDER BY b.distance,d."updatedAt" DESC,d.id DESC) AS rank
    FROM eligible d CROSS JOIN LATERAL (
      SELECT e.start_at, e.embedding <=> ${JSON.stringify(embedding)}::vector AS distance
      FROM file_vectors e
      WHERE e.tenant_id=${ctx.tenantId}::uuid AND e.entry_id=d.entry_id
        AND e.source_id=d."versionId" AND e.model_key=${key}
      ORDER BY distance, e.start_at LIMIT 1
    ) b
  )`;
  const ranking = ranked
    ? hybridRanking
    : Prisma.sql`, ranked AS (
    SELECT d.*, n.start_at, ARRAY[]::text[] AS words, n.rank
    FROM eligible d JOIN nearest n ON n.entry_id=d.entry_id
  )`;
  return rankedPage(
    tx,
    ctx.tenantId,
    query,
    Prisma.sql`${nearest} ${ranking}`,
    ranked?.literal,
  );
}
