import type { Prisma } from '@crm/database';
import type { TenantContext } from './tenant-context';

// First-time members can join from the session that accepted their invite.
// After reactivation even the same millisecond is too early for a fresh login.
export function sessionMembershipFilter(
  sessionCreatedAt: Date,
): Prisma.TenantMemberWhereInput {
  return {
    OR: [
      { sessionsValidAfter: null },
      { sessionsValidAfter: { lt: sessionCreatedAt } },
    ],
  };
}

export interface LockedMembership {
  role: string;
  cutoff: Date | null;
}

// Compare against the locked actor only. Owners and assignees have independent
// cutoffs. A worker uses the original job creation time, even on retry.
export function matchesLockedActor(
  context: TenantContext,
  member: LockedMembership,
): boolean {
  return (
    member.role === context.role &&
    (!member.cutoff ||
      (!!context.sessionCreatedAt && context.sessionCreatedAt > member.cutoff))
  );
}
