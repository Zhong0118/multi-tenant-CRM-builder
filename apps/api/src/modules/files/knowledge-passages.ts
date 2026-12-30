import { Prisma } from '@crm/database';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { fileTextEnabled } from '../attachments/file-text';
import { AssistantFileQuery, fileVisibility } from './file-visibility';
import {
  FileQueryDto,
  type FileSearchHitDto,
  type Library,
  type Scope,
} from './files.dto';

export type PassageRef = {
  library: Library;
  fileId: string;
  versionId: string;
  // Only preview uses null, for a title match without a body offset.
  start: number | null;
};

export type KnowledgePassage = PassageRef & {
  start: number;
  entryId: string;
  title: string;
  filename: string;
  versionNumber: number;
  hit: FileSearchHitDto;
  text: string;
  context?: {
    scope: Scope;
    owner?: string;
    before: string | null;
    after: string | null;
    header: string | null;
  };
};

// Select the physical neighbors before testing their section. A repeated
// heading later in the document must never cause us to jump over a boundary.
function passageContext(tenantId: string) {
  const scope = Prisma.sql`c.tenant_id=${tenantId}::uuid AND c.source_id=d."versionId"
    AND (c.attachment_id IS NOT NULL)=(d.scope='RECORD')`;
  const sameSection = Prisma.sql`c.page=p.page AND c.heading IS NOT DISTINCT FROM p.heading
    AND (c.location - 'row') IS NOT DISTINCT FROM (p.location - 'row')`;
  const body = Prisma.sql`coalesce(v.extracted_text,a.extracted_text)`;
  const headerRow = Prisma.sql`coalesce(p.location->>'headerRow', '1')`;
  return Prisma.sql`, jsonb_build_object('scope',d.scope,
    'owner',(SELECT owner_member_id FROM records WHERE tenant_id=${tenantId}::uuid AND id=d."recordId"),
    'before', (SELECT substring(${body} FROM c.start_at+1 FOR least(c.end_at,p.start_at)-c.start_at)
      FROM (SELECT * FROM file_search_chunks c WHERE ${scope} AND c.start_at<p.start_at
        ORDER BY c.start_at DESC LIMIT 1) c WHERE ${sameSection}
        AND (c.location->>'row' IS DISTINCT FROM ${headerRow} OR p.location->>'row'=${headerRow})),
    'after', (SELECT substring(${body} FROM greatest(c.start_at,p.end_at)+1 FOR c.end_at-greatest(c.start_at,p.end_at))
      FROM (SELECT * FROM file_search_chunks c WHERE ${scope} AND c.start_at>p.start_at
        ORDER BY c.start_at LIMIT 1) c WHERE ${sameSection}),
    'header', (SELECT substring(${body} FROM c.start_at+1 FOR c.end_at-c.start_at)
      FROM file_search_chunks c WHERE ${scope} AND ${sameSection}
        AND p.location->>'row'<>${headerRow} AND c.location->>'row'=${headerRow}
      ORDER BY c.start_at LIMIT 1)
    ) AS context`;
}

// Reuse the live library scope for both preview and replay. Slots preserve
// duplicates and missing references, even when a page spans both libraries.
export async function loadKnowledgePassages(
  tx: Prisma.TransactionClient,
  ctx: TenantContext,
  refs: PassageRef[],
  expand = false,
): Promise<(KnowledgePassage | null)[]> {
  const result = Array<KnowledgePassage | null>(refs.length).fill(null);
  if (!fileTextEnabled()) return result;
  for (const library of ['COMPANY', 'PERSONAL'] as const) {
    const requested = refs.flatMap((ref, slot) =>
      ref.library === library
        ? [{ slot, file: ref.fileId, version: ref.versionId, point: ref.start }]
        : [],
    );
    if (!requested.length) continue;
    const query = expand ? new AssistantFileQuery() : new FileQueryDto();
    query.library = library;
    const { visible } = await fileVisibility(
      tx,
      ctx,
      query,
      undefined,
      'passage',
    );
    // Search may return a literal's offset inside a chunk. For overlapping
    // chunks choose the latest containing start, as in rankedPage.
    const rows = await tx.$queryRaw<
      (KnowledgePassage & { slot: number })[]
    >(Prisma.sql`
      ${visible}
      SELECT r.slot, d.entry_id AS "entryId", d.id AS "fileId", d."versionId",
        d.knowledge->>'library' AS library, d.title, d.filename, d."versionNumber",
        p.start_at AS "start", jsonb_build_object(
          'start',p.start_at,'end',p.end_at,'page',p.page,'paragraph',p.paragraph,
          'heading',p.heading,'location',p.location,'terms',ARRAY[]::text[]
        ) AS hit,
        substring(coalesce(v.extracted_text,a.extracted_text)
          FROM p.start_at+1 FOR p.end_at-p.start_at) AS text
        ${expand ? passageContext(ctx.tenantId) : Prisma.empty}
      FROM jsonb_to_recordset(${JSON.stringify(requested)}::jsonb)
        AS r(slot int, file uuid, version uuid, point int)
      JOIN scoped d ON d.id=r.file AND d."versionId"=r.version
      CROSS JOIN LATERAL (
        SELECT c.start_at,c.end_at,c.page,c.paragraph,c.heading,c.location FROM file_search_chunks c
        WHERE c.tenant_id=${ctx.tenantId}::uuid AND c.source_id=d."versionId"
          AND (c.attachment_id IS NOT NULL)=(d.scope='RECORD')
          AND (r.point IS NULL OR (c.start_at<=r.point AND c.end_at>r.point))
        ORDER BY CASE WHEN r.point IS NULL THEN c.start_at END, c.start_at DESC LIMIT 1
      ) p
      LEFT JOIN workspace_file_versions v ON d.scope<>'RECORD' AND v.tenant_id=${ctx.tenantId}::uuid
        AND v.file_id=d.id AND v.id=d."versionId"
      LEFT JOIN record_attachments a ON d.scope='RECORD' AND a.tenant_id=${ctx.tenantId}::uuid AND a.id=d.id
    `);
    for (const { slot, ...passage } of rows) result[slot] = passage;
  }
  return result;
}
