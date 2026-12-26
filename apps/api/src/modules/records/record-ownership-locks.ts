import {
  recordOwnerFilter,
  recordOwnerMatches,
} from '../objects/record-read-scope';
import {
  isReadable,
  type ResolvedObjectSchema,
} from '../objects/published-object.service';
import { resolvePublishedObjectInTransaction } from '../objects/published-object-transaction';
import { Prisma } from '@crm/database';
import type { configOf } from './record-pool-config';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { ApiException } from '../../common/errors/api.exception';

export async function lockObject(
  tx: Prisma.TransactionClient,
  context: TenantContext,
  code: string,
  mode: 'read' | 'update' = 'read',
) {
  // Runtime commands read the configuration and serialize on the record.
  // A config writer takes its stronger lock up front, never via an upgrade.
  const lock =
    mode === 'update' ? Prisma.sql`FOR NO KEY UPDATE` : Prisma.sql`FOR SHARE`;
  const [object] = await tx.$queryRaw<
    Array<{ id: string } & Required<Parameters<typeof configOf>[0]>>
  >`
    SELECT id, pool_enabled AS "poolEnabled", pool_config_version AS "poolConfigVersion",
      pool_lifecycle_enabled AS "poolLifecycleEnabled", pool_ownership_ttl_hours AS "poolOwnershipTtlHours",
      pool_contact_ttl_hours AS "poolContactTtlHours", pool_follow_up_ttl_hours AS "poolFollowUpTtlHours",
      pool_labels AS "poolLabels", pool_protection_rules AS "poolProtectionRules"
    FROM object_definitions
    WHERE tenant_id = ${context.tenantId}::uuid AND code = ${code}
      AND status = 'ACTIVE' AND deleted_at IS NULL AND active_publication_id IS NOT NULL ${lock}`;
  if (!object) {
    // Preserve the common resolver's authorization-aware archived explanation.
    await resolvePublishedObjectInTransaction(tx, context, code);
    throw new ApiException('OBJECT_NOT_FOUND', 404);
  }
  return object;
}

export async function lockMembers(
  tx: Prisma.TransactionClient,
  context: TenantContext,
  target?: string,
) {
  // NO KEY UPDATE still serializes against member disable and role changes, but
  // lets other transactions' foreign-key checks (created_by, owner) through;
  // FOR UPDATE here deadlocked a claim against the lead creator's own action.
  for (const id of [
    ...new Set([context.memberId, ...(target ? [target] : [])]),
  ].sort()) {
    const rows = await tx.$queryRaw<
      Array<{ id: string; role: string; userId: string; cutoff: Date | null }>
    >`SELECT m.id, m.role, m.user_id AS "userId", m.sessions_valid_after AS cutoff FROM tenant_members m JOIN users u ON u.id = m.user_id JOIN tenants t ON t.id = m.tenant_id WHERE m.tenant_id = ${context.tenantId}::uuid AND m.id = ${id}::uuid AND m.status = 'ACTIVE' AND u.status = 'ACTIVE' AND t.status = 'ACTIVE' FOR NO KEY UPDATE OF m, u`;
    if (!rows.length)
      throw new ApiException(
        id === context.memberId ? 'WORKSPACE_FORBIDDEN' : 'OWNER_INVALID',
        id === context.memberId ? 403 : 400,
      );
    if (
      id === context.memberId &&
      (rows[0].role !== context.role ||
        rows[0].userId !== context.userId ||
        (rows[0].cutoff &&
          (!context.sessionCreatedAt ||
            context.sessionCreatedAt <= rows[0].cutoff)))
    )
      throw new ApiException('WORKSPACE_FORBIDDEN', 403);
  }
}

/** Activities may be entered by an administrator for somebody else's record.
 * Lock that observed owner alongside the actor, before the table and record,
 * because RecordsStore.lockRecord also locks the owner. A changed owner is a
 * conflict; acquiring their member lock after the record would invert this order.
 */
export async function lockRecordActivityTarget(
  tx: Prisma.TransactionClient,
  context: TenantContext,
  resolved: ResolvedObjectSchema,
  recordId: string,
) {
  const observed = await tx.record.findFirst({
    where: {
      tenantId: context.tenantId,
      objectId: resolved.schema.object.id,
      id: recordId,
      deletedAt: null,
      ownerMemberId: recordOwnerFilter(resolved.access, context.memberId, true),
    },
    select: { ownerMemberId: true },
  });
  if (!observed) throw new ApiException('RECORD_NOT_FOUND', 404);
  for (const memberId of [
    ...new Set([
      context.memberId,
      ...(observed.ownerMemberId ? [observed.ownerMemberId] : []),
    ]),
  ].sort()) {
    if (memberId === context.memberId) {
      await lockMembers(tx, context);
    } else {
      // An administrator may log history on a disabled owner's private record.
      // This is a serialization lock, not a new owner assignment.
      await tx.$queryRaw`SELECT id FROM tenant_members WHERE tenant_id = ${context.tenantId}::uuid AND id = ${memberId}::uuid FOR NO KEY UPDATE`;
    }
  }
  await lockObject(tx, context, resolved.schema.object.code);
  const rows = await tx.$queryRaw<
    Array<{
      ownerMemberId: string | null;
      poolStage: string | null;
      ownershipExpiresAt: Date | null;
    }>
  >`
    SELECT owner_member_id AS "ownerMemberId", pool_stage AS "poolStage", ownership_expires_at AS "ownershipExpiresAt"
    FROM records WHERE tenant_id = ${context.tenantId}::uuid AND object_id = ${resolved.schema.object.id}::uuid
      AND id = ${recordId}::uuid AND deleted_at IS NULL FOR UPDATE`;
  if (!rows.length) throw new ApiException('RECORD_NOT_FOUND', 404);
  if (rows[0].ownerMemberId !== observed.ownerMemberId)
    throw new ApiException('RECORD_VERSION_CONFLICT', 409);
  return rows[0];
}

export async function assertAssignableOwner(
  tx: Prisma.TransactionClient,
  context: TenantContext,
  code: string,
  memberId: string,
) {
  const target = await tx.tenantMember.findFirst({
    where: {
      tenantId: context.tenantId,
      id: memberId,
      status: 'ACTIVE',
      user: { status: 'ACTIVE' },
    },
  });
  if (!target) throw new ApiException('OWNER_INVALID', 400);
  const resolved = await resolvePublishedObjectInTransaction(
    tx,
    {
      ...context,
      memberId: target.id,
      userId: target.userId,
      role: target.role,
    },
    code,
  );
  if (
    !isReadable(resolved.schema, resolved.access) ||
    !resolved.access.canUpdate ||
    // A leader may see peer records while their own title is hidden.
    !recordOwnerMatches(
      recordOwnerFilter(resolved.access, memberId, true),
      memberId,
    )
  )
    throw new ApiException('OWNER_INVALID', 400, {
      message: '目标成员需具有该业务表的读取和处理权限。',
    });
}
