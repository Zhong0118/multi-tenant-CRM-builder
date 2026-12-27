import type { Prisma } from '@crm/database';
import { ApiException } from '../errors/api.exception';
import type { TenantContext } from './tenant-context';

/** Check the original device and current membership in the caller's transaction.
 * A disabled and then reactivated membership still requires a fresh session. */
export async function assertCurrentSession(
  tx: Prisma.TransactionClient,
  context: TenantContext,
  sessionId: string,
): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT s.id
    FROM tenant_members m
    JOIN tenants t ON t.id = m.tenant_id
    JOIN users u ON u.id = m.user_id
    JOIN sessions s ON s.user_id = u.id
    WHERE m.tenant_id = ${context.tenantId}::uuid
      AND m.id = ${context.memberId}::uuid AND m.user_id = ${context.userId}::uuid
      AND m.status = 'ACTIVE' AND m.role = ${context.role}::"MemberRole"
      AND t.status = 'ACTIVE' AND u.status = 'ACTIVE'
      AND s.id = ${sessionId}::uuid AND s.revoked_at IS NULL
      AND s.expires_at > clock_timestamp()
      AND (m.sessions_valid_after IS NULL OR s.created_at > m.sessions_valid_after)`;
  if (rows.length !== 1) throw new ApiException('WORKSPACE_FORBIDDEN', 403);
}
