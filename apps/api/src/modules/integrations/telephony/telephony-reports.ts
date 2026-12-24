import type { Prisma } from '@crm/database';
import { ApiException } from '../../../common/errors/api.exception';
import type { TenantContext } from '../../../common/tenancy/tenant-context';
import type {
  CALL_STATUSES,
  CallTotalsDto,
  TelephonyReportQueryDto,
  TelephonyCallQueryDto,
} from './telephony.dto';

/** The record timeline separately enforces record and field visibility. Global reports never inherit that exception. */
export function reportScope(
  context: TenantContext,
  query: TelephonyReportQueryDto,
  recordHistory = false,
) {
  const from = query.dateFrom ? new Date(query.dateFrom) : undefined;
  const to = query.dateTo ? new Date(query.dateTo) : undefined;
  if (from && to && from > to) throw new ApiException('VALIDATION_FAILED', 400);
  const actorMemberId =
    context.role === 'TENANT_ADMIN' || recordHistory
      ? query.memberId
      : context.memberId;
  return {
    tenantId: context.tenantId,
    actorMemberId,
    mode: query.mode,
    createdAt: { gte: from, lte: to },
  };
}

const statusCounter = {
  CONNECTED: 'connected',
  NOT_CONNECTED: 'missed',
  REQUESTED: 'requested',
  ACCEPTED: 'accepted',
  UNKNOWN: 'unknown',
  FAILED: 'failed',
  ENDED: 'ended',
} as const satisfies Record<
  (typeof CALL_STATUSES)[number],
  keyof CallTotalsDto
>;

function emptyTotals(): CallTotalsDto {
  return {
    total: 0,
    connected: 0,
    missed: 0,
    connectedSeconds: 0,
    requested: 0,
    accepted: 0,
    unknown: 0,
    failed: 0,
    ended: 0,
  };
}

export async function summarizeCalls(
  tx: Prisma.TransactionClient,
  context: TenantContext,
  query: TelephonyReportQueryDto,
) {
  // Count calls, not activities or callbacks. One durable row per dial request.
  const mode = query.mode ?? 'YUNSHENG';
  const rows = await tx.telephonyCall.groupBy({
    by: ['actorMemberId', 'status'],
    where: { ...reportScope(context, query), mode },
    _count: { _all: true },
    _sum: { durationSeconds: true },
  });
  const totals = emptyTotals();
  const members = new Map<string, CallTotalsDto>();
  for (const row of rows) {
    const actor = members.get(row.actorMemberId) ?? emptyTotals();
    members.set(row.actorMemberId, actor);
    for (const result of [totals, actor]) {
      result.total += row._count._all;
      result[statusCounter[row.status as keyof typeof statusCounter]] +=
        row._count._all;
      if (row.status === 'CONNECTED')
        result.connectedSeconds += row._sum.durationSeconds ?? 0;
    }
  }
  return { mode, totals, members };
}

export async function lastMissedCalls(
  tx: Prisma.TransactionClient,
  context: TenantContext,
  query: TelephonyCallQueryDto,
) {
  if (query.recordId || query.objectCode)
    throw new ApiException('VALIDATION_FAILED', 400);
  const { tenantId, actorMemberId, createdAt } = reportScope(context, query);
  const mode = query.mode ?? 'YUNSHENG';
  const from = createdAt.gte ?? null;
  const to = createdAt.lte ?? null;
  const actor = actorMemberId ?? null;
  // Pick the latest attempt BEFORE testing the end date/result. A more recent
  // successful call must suppress an old miss even outside the selected period.
  const [page] = await tx.$queryRaw<Array<{ ids: string[]; total: number }>>`
    WITH latest AS (
      SELECT DISTINCT ON (actor_member_id,callee_phone) id,status,created_at
      FROM telephony_calls
      WHERE tenant_id=${tenantId}::uuid AND mode=${mode}
        AND (${actor}::uuid IS NULL OR actor_member_id=${actor}::uuid)
        AND (${from}::timestamptz IS NULL OR created_at>=${from}::timestamptz)
      ORDER BY actor_member_id,callee_phone,created_at DESC,id DESC
    ), missed AS (
      SELECT id,created_at FROM latest WHERE status='NOT_CONNECTED'
        AND (${to}::timestamptz IS NULL OR created_at<=${to}::timestamptz)
    )
    SELECT count(*)::int AS total,
      ARRAY(SELECT id FROM missed ORDER BY created_at DESC,id DESC
        LIMIT ${query.limit} OFFSET ${(query.page - 1) * query.limit}) AS ids
    FROM missed`;
  const calls = page.ids.length
    ? await tx.telephonyCall.findMany({
        where: { tenantId, id: { in: page.ids } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      })
    : [];
  return { calls, total: page.total };
}
