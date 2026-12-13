import { type RecordOwnerFilter } from '../objects/record-read-scope';
import type { Prisma } from '@crm/database';
import type { TenantContext } from '../../common/tenancy/tenant-context';

/** Even company-wide record access only grants an employee a pool preview. */
export function isPoolPreview(
  context: TenantContext,
  record: { inPublicPool?: boolean },
): boolean {
  return record.inPublicPool === true && context.role !== 'TENANT_ADMIN';
}

/** Read-only, caller-transaction visibility seam for proposal history. */
export async function visibleRecordIdsInTransaction(
  tx: Prisma.TransactionClient,
  context: TenantContext,
  objectId: string,
  ids: string[],
  ownerMemberId?: RecordOwnerFilter,
): Promise<string[]> {
  const rows = await tx.record.findMany({
    where: {
      tenantId: context.tenantId,
      objectId,
      id: { in: [...new Set(ids)] },
      deletedAt: null,
      ...(ownerMemberId ? { ownerMemberId } : {}),
    },
    select: { id: true },
  });
  return rows.map((row) => row.id);
}
