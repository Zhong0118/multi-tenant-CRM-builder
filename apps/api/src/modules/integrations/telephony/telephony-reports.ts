import type { Prisma } from '@crm/database';
import { ApiException } from '../../../common/errors/api.exception';
import type { TenantContext } from '../../../common/tenancy/tenant-context';
import type {
  CALL_STATUSES,
  CallTotalsDto,
  TelephonyReportQueryDto,
  TelephonyCallQueryDto,
  TeamCallQueryDto,
  TeamCallReportDto,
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
  return {
    mode,
    ...(await aggregateCalls(tx, { ...reportScope(context, query), mode })),
  };
}

async function aggregateCalls(
  tx: Prisma.TransactionClient,
  where: Prisma.TelephonyCallWhereInput,
) {
  const rows = await tx.telephonyCall.groupBy({
    by: ['actorMemberId', 'status'],
    where,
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
  return { totals, members };
}

// No authority derives from being the group leader or supervising a supervisor.
export async function directReports(
  tx: Prisma.TransactionClient,
  context: TenantContext,
  take?: number,
) {
  if (context.role !== 'EMPLOYEE') return [];
  const active = {
    tenantId: context.tenantId,
    role: 'EMPLOYEE' as const,
    status: 'ACTIVE' as const,
    user: { status: 'ACTIVE' as const },
  };
  const supervisor = await tx.tenantMember.findFirst({
    where: { ...active, id: context.memberId, userId: context.userId },
    select: { groupId: true },
  });
  if (!supervisor?.groupId) return [];
  return tx.tenantMember.findMany({
    where: {
      ...active,
      groupId: supervisor.groupId,
      supervisorMemberId: context.memberId,
      supervisorSince: { not: null },
    },
    select: {
      id: true,
      displayName: true,
      supervisorSince: true,
      user: { select: { displayName: true } },
    },
    take,
  });
}

// A separate projection keeps raw numbers, notes, IDs, recording URLs and supplier
// errors out of supervisor responses even when the underlying record is readable.
export async function teamCallReport(
  tx: Prisma.TransactionClient,
  context: TenantContext,
  query: TeamCallQueryDto,
): Promise<TeamCallReportDto> {
  const reports = (await directReports(tx, context)).filter(
    (member) => !query.memberId || member.id === query.memberId,
  );
  if (!reports.length)
    throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403, {
      message: '当前没有可查看的直属成员，请刷新通话记录。',
    });
  const mode = query.mode ?? 'YUNSHENG';
  const { tenantId, createdAt } = reportScope(context, query);
  const where = {
    tenantId,
    mode,
    createdAt,
    OR: reports.map((member) => ({
      actorMemberId: member.id,
      createdAt: { gte: member.supervisorSince! },
    })),
  };
  const { totals, members } = await aggregateCalls(tx, where);
  const detail = { ...where, status: query.status };
  const items = await tx.telephonyCall.findMany({
    where: detail,
    select: {
      actorMemberId: true,
      createdAt: true,
      status: true,
      durationSeconds: true,
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    skip: (query.page - 1) * query.limit,
    take: query.limit,
  });
  return {
    mode,
    totals,
    members: reports
      .map((member) => ({
        memberId: member.id,
        displayName: member.displayName ?? member.user.displayName ?? '成员',
        since: member.supervisorSince!.toISOString(),
        ...(members.get(member.id) ?? emptyTotals()),
      }))
      .sort(
        (a, b) =>
          b.connected - a.connected ||
          b.total - a.total ||
          a.memberId.localeCompare(b.memberId),
      ),
    items: items.map(
      ({ actorMemberId, createdAt, status, durationSeconds }) => ({
        memberId: actorMemberId,
        createdAt: createdAt.toISOString(),
        status,
        durationSeconds,
      }),
    ),
    total: query.status
      ? await tx.telephonyCall.count({ where: detail })
      : totals.total,
  };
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
