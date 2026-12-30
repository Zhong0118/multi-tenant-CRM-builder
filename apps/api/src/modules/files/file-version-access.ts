import { Prisma } from '@crm/database';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { ApiException } from '../../common/errors/api.exception';
import {
  FileQueryDto,
  type FileItemDto,
  type FileVersionDto,
  type Library,
} from './files.dto';
import {
  filePage,
  versionEntry,
  versionFields,
  visibleVersion,
} from './file-visibility';
type Tx = Prisma.TransactionClient;
const missing = () => new ApiException('RECORD_NOT_FOUND', 404);
const forbidden = () => new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
export async function lookupItem(
  tx: Tx,
  context: TenantContext,
  id: string,
  query = new FileQueryDto(),
) {
  const [item] = (await filePage(tx, context, query, id)).items;
  if (!item) throw missing();
  return item;
}
export async function lockedItem(
  tx: Tx,
  context: TenantContext,
  id: string,
  lock: 'read' | 'write',
  query?: FileQueryDto,
) {
  // Publishing, replacement and deletion take the same file lock. Its selected
  // version and version history therefore describe one file state.
  await tx.$queryRaw(Prisma.sql`SELECT id FROM workspace_files
      WHERE id=${id}::uuid AND tenant_id=${context.tenantId}::uuid AND deleted_at IS NULL
        AND (scope <> 'PERSONAL' OR owner_member_id=${context.memberId}::uuid)
      ${lock === 'write' ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR SHARE`}`);
  return lookupItem(tx, context, id, query);
}
export async function versions(
  tx: Tx,
  context: TenantContext,
  item: FileItemDto,
  versionId?: string,
) {
  if (item.scope === 'RECORD') {
    if (versionId && versionId !== item.id) return [];
    const {
      id,
      filename,
      byteSize,
      status,
      parseStatus,
      parseError,
      parseQueued,
      parserRevision,
      knowledge,
      effectiveFrom,
      effectiveUntil,
      versionNumber,
    } = item;
    return [
      {
        id,
        filename,
        byteSize,
        status,
        parseStatus,
        parseError,
        parseQueued,
        parserRevision,
        knowledge,
        effectiveFrom,
        effectiveUntil,
        versionNumber,
      },
    ];
  }
  return tx.$queryRaw<
    FileVersionDto[]
  >(Prisma.sql`SELECT v.id,${versionFields(context)} FROM workspace_files f
   JOIN workspace_file_versions v ON v.tenant_id=f.tenant_id AND v.file_id=f.id
   ${versionEntry(context)}
   WHERE f.tenant_id=${context.tenantId}::uuid AND f.id=${item.id}::uuid AND v.deleted_at IS NULL AND ${visibleVersion(context)}
   ${versionId ? Prisma.sql`AND v.id=${versionId}::uuid` : Prisma.empty} ORDER BY v.version_number DESC`);
}
export async function textVersion(
  tx: Tx,
  context: TenantContext,
  id: string,
  versionId: string,
  operation: 'read' | 'parse' | 'knowledge',
  library?: Library,
) {
  const write = operation !== 'read';
  let item = await lockedItem(tx, context, id, write ? 'write' : 'read');
  if (item.scope === 'RECORD') {
    // Record ownership and attachment removal are serialized on the record.
    // Re-evaluate file visibility after waiting for a concurrent transfer.
    await tx.$queryRaw(Prisma.sql`SELECT id FROM records
        WHERE tenant_id=${context.tenantId}::uuid AND id=${item.recordId}::uuid
        ${write ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR SHARE`}`);
    item = await lookupItem(tx, context, id);
  }
  const [version] = await versions(tx, context, item, versionId);
  if (!version || version.status === 'WITHDRAWN') throw missing();
  if (
    operation === 'parse' &&
    !item.canManage &&
    !(item.scope === 'COMPANY' && version.status === 'DRAFT')
  )
    throw forbidden();
  if (
    library &&
    (version.knowledge?.library !== library || !version.knowledge.category)
  )
    throw missing();
  return { item, version };
}
