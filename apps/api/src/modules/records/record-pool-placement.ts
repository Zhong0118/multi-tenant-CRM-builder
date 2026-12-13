import type { TenantContext } from '../../common/tenancy/tenant-context';
import type { CreateRecordCommandInput } from './record-command';
import type { RecordsStore } from './records.repository';
import { ownershipDeadline } from './record-ownership';

/**
 * Where a record created one at a time starts on a table running the staged
 * pool. Without it such records had no stage at all: never reclaimed, absent
 * from every pool view and shown only as 旧记录.
 *
 * - An administrator who names no owner puts the record in the lead pool,
 *   where any permitted employee can claim it.
 * - An administrator who names an owner assigns it: 待联系 with the table's
 *   contact deadline, exactly as assigning from the pool does.
 * - An employee creates their own customer in 待联系, with the contact deadline.
 *
 * A named recipient must be able to work on their own record even when the
 * table has no staged pool. Imports check that recipient once per batch.
 */
export async function initialPoolPlacement(
  store: RecordsStore,
  context: TenantContext,
  objectCode: string,
  requestedOwner: string | null | undefined,
  now: Date,
): Promise<Partial<CreateRecordCommandInput>> {
  // Employees always create for themselves, including create-only workflow
  // targets. Only an administrator can name a recipient.
  if (context.role === 'TENANT_ADMIN' && requestedOwner) {
    await store.lockActiveOwners(requestedOwner, objectCode);
  }
  const pool = (await store.findPoolLifecycle?.(objectCode)) ?? null;
  if (!pool) return {};
  const at = now.toISOString();
  // Creating a record is not contact with it: an employee's own record starts
  // waiting for contact like a claimed lead, and moves on when the employee
  // confirms contact or logs an activity with a contact outcome.
  if (context.role === 'EMPLOYEE') {
    return {
      poolStage: 'PENDING_CONTACT',
      poolOrigin: 'LEAD_POOL',
      poolClaimedAt: at,
      inPublicPool: false,
      ownershipExpiresAt: ownershipDeadline(
        pool.contactTtlHours,
        now,
      )!.toISOString(),
    };
  }
  if (requestedOwner === undefined || requestedOwner === null) {
    return {
      poolStage: 'LEAD_POOL',
      poolOrigin: 'LEAD_POOL',
      inPublicPool: true,
    };
  }
  return {
    poolStage: 'PENDING_CONTACT',
    poolOrigin: 'LEAD_POOL',
    poolClaimedAt: at,
    inPublicPool: false,
    ownershipExpiresAt: ownershipDeadline(
      pool.contactTtlHours,
      now,
    )!.toISOString(),
  };
}
