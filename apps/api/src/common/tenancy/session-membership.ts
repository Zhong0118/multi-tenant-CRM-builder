import type { Prisma } from '@crm/database';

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
