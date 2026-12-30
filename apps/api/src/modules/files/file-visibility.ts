import { Prisma } from '@crm/database';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { listPublishedObjectsInTransaction } from '../objects/published-object.repository';
import {
  resolvePublishedObjectRecord,
  isReadable,
} from '../objects/published-object.service';
import {
  recordOwnerFilter,
  recordOwnerIds,
} from '../objects/record-read-scope';
import {
  MAX_ATTACHMENT_BYTES,
  PARSEABLE_FILENAME_PATTERN,
} from '../attachments/attachment-policy';
import { fileTextEnabled } from '../attachments/file-text';
import { canReadPublicPool } from '../records/record-list-query';
import { type FileItemDto, FileQueryDto } from './files.dto';
import { searchIntent, searchKnowledge } from './knowledge-search';

type Tx = Prisma.TransactionClient;
export async function objectGrants(tx: Tx, context: TenantContext) {
  const objects = await listPublishedObjectsInTransaction(tx, context);
  return objects.flatMap((object) => {
    const resolved = resolvePublishedObjectRecord(object, context.role);
    const { access, schema } = resolved;
    if (!isReadable(schema, access)) return [];
    // Personal knowledge references follow current field permissions, including
    // the separate column policy on a teammate's records.
    const fields = schema.fields.filter((field) => field.type === 'ATTACHMENT');
    const permissions = (rights: typeof access.fields) =>
      Object.fromEntries(
        fields.flatMap(({ id, fieldKey }) =>
          Object.hasOwn(rights, fieldKey) && rights[fieldKey] !== 'HIDDEN'
            ? [[id, rights[fieldKey]]]
            : [],
        ),
      );
    return [
      {
        id: object.id,
        code: object.code,
        name: schema.object.name,
        owners: recordOwnerIds(recordOwnerFilter(access, context.memberId)),
        writers: recordOwnerIds(
          recordOwnerFilter(access, context.memberId, true),
        ),
        writable: access.canUpdate && access.updateScope !== 'NONE',
        pool: canReadPublicPool(resolved),
        own: permissions(access.fields),
        peer:
          access.readScope === 'GROUP' && access.groupFieldAccess
            ? permissions(access.groupFieldAccess)
            : null,
        editFields: access.canUpdate,
      },
    ];
  });
}

// A newer activated release retires its predecessor. Withdrawing or expiring it
// does not silently republish history. A cancelled future release never takes over.
// Check at statement start, including after waiting on a publishing or record lock.
export const activePublication = Prisma.sql`(v.status = 'PUBLISHED' AND (v.effective_until IS NULL OR v.effective_until > statement_timestamp())
        AND v.id = (
          SELECT h.id FROM workspace_file_versions h
          WHERE h.tenant_id = f.tenant_id AND h.file_id = f.id AND h.deleted_at IS NULL
            AND h.published_at IS NOT NULL AND greatest(h.effective_from, h.published_at) <= statement_timestamp()
            AND (h.effective_until IS NULL OR h.effective_until > greatest(h.effective_from, h.published_at))
            AND (h.withdrawn_at IS NULL OR h.withdrawn_at >= greatest(h.effective_from, h.published_at))
          ORDER BY h.version_number DESC LIMIT 1
        ))`;

export function visibleVersion(context: TenantContext) {
  if (context.role === 'TENANT_ADMIN') return Prisma.sql`TRUE`;
  return Prisma.sql`(
    f.scope <> 'COMPANY'
    OR (v.status = 'DRAFT' AND v.uploaded_by_member_id = ${context.memberId}::uuid)
    OR ${activePublication}
  )`;
}

// Company selection is shared. All other references belong to this member,
// including those pointing at a readable business object or record.
export function versionEntry(context: TenantContext) {
  return Prisma.sql`LEFT JOIN file_knowledge_entries k
    ON k.tenant_id=f.tenant_id AND k.file_id=f.id AND k.version_id=v.id
    AND ((f.scope='COMPANY' AND k.owner_user_id IS NULL)
      OR (f.scope<>'COMPANY' AND k.owner_user_id=${context.userId}::uuid))`;
}

function knowledge(context: TenantContext, attachment = false) {
  if (!fileTextEnabled()) return Prisma.sql`NULL::jsonb AS knowledge`;
  const company = attachment
    ? Prisma.sql`FALSE`
    : Prisma.sql`f.scope='COMPANY'`;
  const eligible = attachment
    ? Prisma.sql`a.parse_status='READY' AND a.extracted_text IS NOT NULL`
    : Prisma.sql`v.parse_status='READY' AND v.extracted_text IS NOT NULL
        AND CASE WHEN ${company} THEN ${activePublication} ELSE v.id=f.current_version_id END`;
  return Prisma.sql`CASE WHEN ${eligible} THEN jsonb_build_object(
    'library', CASE WHEN ${company} THEN 'COMPANY' ELSE 'PERSONAL' END,
    'category', k.category,
    'indexed', k.id IS NOT NULL AND EXISTS(
      SELECT 1 FROM file_search_chunks c WHERE c.tenant_id=k.tenant_id AND c.source_id=coalesce(k.version_id,k.attachment_id)
    ),
    'canManage', (NOT (${company}) OR ${context.role === 'TENANT_ADMIN'})
  ) END AS knowledge`;
}

function queued(context: TenantContext, source: Prisma.Sql) {
  return Prisma.sql`EXISTS(SELECT FROM background_jobs j WHERE j.tenant_id=${context.tenantId}::uuid AND j.user_id=${context.userId}::uuid
    AND j.kind='FILE_PARSE' AND j.source_id=${source} AND j.status IN ('QUEUED','RUNNING'))`;
}

const disabled = Prisma.sql`'UNSUPPORTED'::text AS "parseStatus", NULL::text AS "parseError",false AS "parseQueued",NULL::text AS "parserRevision"`;
export const versionFields = (context: TenantContext) => Prisma.sql`
  v.filename, v.byte_size AS "byteSize", v.version_number AS "versionNumber",
  v.status, v.effective_from AS "effectiveFrom", v.effective_until AS "effectiveUntil",
  ${fileTextEnabled() ? Prisma.sql`v.parse_status AS "parseStatus", v.parse_error AS "parseError",${queued(context, Prisma.sql`v.id`)} AS "parseQueued",v.parser_revision AS "parserRevision"` : disabled},
  ${knowledge(context)}`;

// Internal only. An omitted library combines both libraries in a single ranking.
// Assistant retrieval never uses public pool visibility.
export class AssistantFileQuery extends FileQueryDto {}

export async function fileVisibility(
  tx: Tx,
  context: TenantContext,
  query: FileQueryDto,
  id?: string,
  entryMode?: 'semantic' | 'hybrid' | 'passage',
) {
  const admin = context.role === 'TENANT_ADMIN';
  const copy = query.copyToRecord === 'true';
  const canManage = Prisma.sql`(${admin} OR f.scope='PERSONAL')`;
  const assistant = query instanceof AssistantFileQuery;
  const companyLibrary = query.library === 'COMPANY';
  const grants =
    companyLibrary || query.scope === 'PERSONAL' || query.scope === 'COMPANY'
      ? []
      : await objectGrants(tx, context);
  const keyword = query.q?.trim();
  const lookup = entryMode === 'semantic' || entryMode === 'passage';
  const ranked =
    !lookup && (query.library || assistant) && keyword && fileTextEnabled()
      ? searchIntent(keyword)
      : undefined;
  // Keep the full body out of the page DTO, even on an empty query. NULLIF
  // produces a null excerpt for non-matches. A negative start clips at char 1.
  const excerpt = (column: Prisma.Sql) =>
    lookup
      ? Prisma.sql`0::int`
      : ranked
        ? ranked.position(column)
        : keyword && fileTextEnabled()
          ? Prisma.sql`substring(${column} FROM nullif(strpos(lower(${column}), lower(${keyword})), 0) - 40 FOR 260)`
          : Prisma.sql`NULL::text`;
  const peer = Prisma.sql`(g.peer IS NOT NULL AND NOT r.in_public_pool AND r.owner_member_id IS NOT NULL AND r.owner_member_id <> ${context.memberId}::uuid)`;
  const fieldAccess = Prisma.sql`(CASE WHEN ${peer} THEN g.peer ELSE g.own END ->> a.field_id::text)`;
  const visible = Prisma.sql`
    WITH grants AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(grants)}::jsonb)
        AS g(id uuid, code text, name text, owners uuid[], writers uuid[], writable boolean, pool boolean, own jsonb, peer jsonb, "editFields" boolean)
    ), visible AS (
      SELECT f.id, f.scope, f.title, ${versionFields(context)}, v.id AS "versionId",
        CASE WHEN v.status <> 'WITHDRAWN' AND v.parse_status='READY'
          THEN ${excerpt(Prisma.sql`v.extracted_text`)} END AS ${entryMode || ranked ? Prisma.sql`literal_at` : Prisma.sql`excerpt`},
        ${entryMode ? Prisma.sql`k.id AS entry_id,` : Prisma.empty}
        g.code AS "objectCode", g.name AS "objectName", NULL::uuid AS "recordId", NULL::text AS "recordTitle",
        ${canManage} AS "canManage",
        greatest(v.created_at, v.published_at, v.withdrawn_at) AS "updatedAt"
      FROM workspace_files f
      LEFT JOIN grants g ON g.id = f.object_id
      CROSS JOIN LATERAL (
        SELECT v.* FROM workspace_file_versions v
        WHERE v.file_id = f.id AND v.tenant_id = f.tenant_id AND v.deleted_at IS NULL
          AND ${
            copy
              ? Prisma.sql`CASE WHEN f.scope='COMPANY' THEN ${activePublication} ELSE v.status='PUBLISHED' AND v.id=f.current_version_id END`
              : assistant
                ? Prisma.sql`CASE WHEN f.scope='COMPANY' THEN ${activePublication} ELSE v.id=f.current_version_id END`
                : companyLibrary
                  ? activePublication
                  : visibleVersion(context)
          }
        ORDER BY (NOT ${admin} AND v.status = 'PUBLISHED') DESC, v.version_number DESC LIMIT 1
      ) v
      ${versionEntry(context)}
      WHERE f.tenant_id = ${context.tenantId}::uuid AND f.deleted_at IS NULL
        ${query.library ? Prisma.sql`AND k.id IS NOT NULL AND (f.scope='COMPANY')=${companyLibrary}` : Prisma.empty}
        AND (f.scope = 'COMPANY' OR (f.scope = 'PERSONAL' AND f.owner_member_id = ${context.memberId}::uuid)
             OR (f.scope = 'OBJECT' AND g.id IS NOT NULL))
        ${copy ? Prisma.sql`AND ${canManage} AND v.byte_size <= ${MAX_ATTACHMENT_BYTES}` : Prisma.empty}
        ${id ? Prisma.sql`AND f.id = ${id}::uuid` : Prisma.empty}

      UNION ALL

      SELECT a.id, 'RECORD', a.filename, a.filename, a.byte_size, 1, 'PUBLISHED', NULL::timestamptz, NULL::timestamptz,
        ${fileTextEnabled() ? Prisma.sql`COALESCE(a.parse_status, CASE WHEN a.filename ~* ${PARSEABLE_FILENAME_PATTERN} THEN 'PENDING' ELSE 'UNSUPPORTED' END), a.parse_error,${queued(context, Prisma.sql`a.id`)},a.parser_revision` : disabled},
        ${knowledge(context, true)}, a.id, CASE WHEN a.parse_status='READY' THEN ${excerpt(Prisma.sql`a.extracted_text`)} END,
        ${entryMode ? Prisma.sql`k.id,` : Prisma.empty}
        g.code, g.name, r.id, r.title,
        ((NOT r.in_public_pool OR ${admin}) AND
          (a.field_id IS NULL OR ${fieldAccess}='EDIT') AND
          ((g.writable AND (g.writers IS NULL OR r.owner_member_id = ANY(g.writers)))
            OR (a.field_id IS NOT NULL AND g."editFields" AND ${peer}))),
        a.created_at
      FROM record_attachments a
      JOIN records r ON r.id = a.record_id AND r.tenant_id = a.tenant_id
      JOIN grants g ON g.id = r.object_id
      LEFT JOIN file_knowledge_entries k
        ON k.tenant_id=a.tenant_id AND k.attachment_id=a.id AND k.version_id IS NULL
        AND k.owner_user_id=${context.userId}::uuid
      WHERE a.tenant_id = ${context.tenantId}::uuid AND a.deleted_at IS NULL AND r.deleted_at IS NULL
        ${query.library ? Prisma.sql`AND k.id IS NOT NULL` : Prisma.empty}
        AND (a.field_id IS NULL OR ((NOT r.in_public_pool OR ${admin}) AND ${fieldAccess} IS NOT NULL))
        AND (g.owners IS NULL OR r.owner_member_id = ANY(g.owners) OR (g.pool AND r.in_public_pool))
        ${copy ? Prisma.sql`AND FALSE` : assistant ? Prisma.sql`AND NOT r.in_public_pool AND r.owner_member_id IS NOT NULL` : Prisma.empty}
        ${id ? Prisma.sql`AND a.id = ${id}::uuid` : Prisma.empty}
    ), scoped AS (
      SELECT * FROM visible WHERE TRUE
        ${assistant ? Prisma.sql`AND knowledge->>'category' IS NOT NULL AND knowledge->>'indexed'='true'` : Prisma.empty}
        ${query.library ? Prisma.sql`AND knowledge->>'library'=${query.library} AND knowledge->>'category' IS NOT NULL` : Prisma.empty}
        ${query.imagesOnly ? Prisma.sql`AND filename ~* '[.](png|jpe?g|webp)$'` : Prisma.empty}
        ${query.scope === 'ALL' ? Prisma.empty : Prisma.sql`AND scope = ${query.scope}`}
        ${query.objectCode ? Prisma.sql`AND "objectCode" = ${query.objectCode}` : Prisma.empty}
    )`;
  return { visible, ranked, keyword };
}

// Uncollected Office versions have no search chunks. Look up only the first
// literal match on the authorized result page, in the same statement snapshot.
function literalLocation(tenantId: string, keyword: string) {
  return Prisma.sql` || CASE WHEN page_items.excerpt IS NULL THEN '{}'::jsonb ELSE
    jsonb_build_object('searchHit', (
      WITH original AS MATERIALIZED (
        SELECT extracted_text AS body,parse_metadata AS blocks FROM workspace_file_versions
        WHERE page_items.scope<>'RECORD' AND tenant_id=${tenantId}::uuid AND id=page_items."versionId" AND parse_metadata IS NOT NULL
        UNION ALL
        SELECT extracted_text,parse_metadata FROM record_attachments
        WHERE page_items.scope='RECORD' AND tenant_id=${tenantId}::uuid AND id=page_items."versionId" AND parse_metadata IS NOT NULL
      ), hit AS (
        SELECT *,strpos(lower(body),lower(${keyword}))-1 AS point FROM original
      )
      SELECT jsonb_build_object('start',point,'end',point+char_length(${keyword}::text),
        'page',1,'paragraph',n,'terms',ARRAY[${keyword}::text],
        'location',block-ARRAY['start','end','title'],
        'heading',(
          SELECT substring(body FROM (h.element->>'start')::int+1 FOR least(180,(h.element->>'end')::int-(h.element->>'start')::int))
          FROM jsonb_array_elements(blocks) AS h(element) WHERE h.element->>'title'='true'
            AND (h.element->>'start')::int<=point AND h.element->'slide' IS NOT DISTINCT FROM block->'slide'
          ORDER BY (h.element->>'start')::int DESC LIMIT 1
        ))
      FROM hit,jsonb_array_elements(blocks) WITH ORDINALITY AS b(block,n)
      WHERE (block->>'start')::int<=point AND (block->>'end')::int>point LIMIT 1
    )) END`;
}

export async function filePage(
  tx: Tx,
  context: TenantContext,
  query: FileQueryDto,
  id?: string,
) {
  const { visible, ranked, keyword } = await fileVisibility(
    tx,
    context,
    query,
    id,
  );
  const info = {
    page: query.page,
    limit: query.limit,
    textEnabled: fileTextEnabled(),
  };
  if (ranked) {
    const results = await searchKnowledge(
      tx,
      context.tenantId,
      visible,
      query,
      ranked,
    );
    return { ...results, ...info };
  }
  const category = query.category?.trim();
  const [page] = await tx.$queryRaw<
    { items: FileItemDto[]; total: number; categories?: string[] }[]
  >(Prisma.sql`
    ${visible}, filtered AS (
      SELECT * FROM scoped WHERE TRUE
        ${query.library && category ? Prisma.sql`AND knowledge->>'category'=${category}` : Prisma.empty}
        ${keyword ? Prisma.sql`AND (excerpt IS NOT NULL OR strpos(lower(title), lower(${keyword})) > 0 OR strpos(lower(filename), lower(${keyword})) > 0)` : Prisma.empty}
    ), page_items AS (
      SELECT * FROM filtered ORDER BY "updatedAt" DESC, id DESC LIMIT ${query.limit} OFFSET ${(query.page - 1) * query.limit}
    )
    SELECT (SELECT count(*)::int FROM filtered) AS total,
      ${query.library ? Prisma.sql`ARRAY(SELECT DISTINCT knowledge->>'category' FROM scoped ORDER BY 1) AS categories,` : Prisma.empty}
      COALESCE(jsonb_agg(to_jsonb(page_items) ${keyword && fileTextEnabled() ? literalLocation(context.tenantId, keyword) : Prisma.empty} ORDER BY "updatedAt" DESC, id DESC), '[]'::jsonb) AS items
    FROM page_items
  `);
  return { ...page, ...info };
}
