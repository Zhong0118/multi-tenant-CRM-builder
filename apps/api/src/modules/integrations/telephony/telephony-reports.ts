import { Prisma } from '@crm/database';
import { ApiException } from '../../../common/errors/api.exception';
import type { TenantContext } from '../../../common/tenancy/tenant-context';
import type {
  CallTotalsDto,
  CallRankingQueryDto,
  CallPeriodQueryDto,
  MemberCallTotalsDto,
  TelephonyReportQueryDto,
  TelephonyCallQueryDto,
  TeamCallQueryDto,
  TeamCallItemDto,
} from './telephony.dto';

type Tx = Prisma.TransactionClient;
type Calendar = {
  timezone: string;
  today: string;
  start: Date | null;
  end: Date | null;
  recent: Date;
  tomorrow: Date;
};

// Resolve the two local midnights independently, including on 23/25-hour days.
// Timestamp clients retain their inclusive millisecond end point.
async function calendar(
  tx: Tx,
  tenantId: string,
  query: TelephonyReportQueryDto,
) {
  const { dateFrom: from, dateTo: to } = query;
  const day = (value?: string) =>
    value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
  for (const value of [from, to])
    if (value && !Number.isFinite(Date.parse(value)))
      throw new ApiException('VALIDATION_FAILED', 400);
  const [result] = await tx.$queryRaw<Calendar[]>`
    WITH company AS (SELECT timezone,(CURRENT_TIMESTAMP AT TIME ZONE timezone)::date AS d
      FROM tenants WHERE id=${tenantId}::uuid)
    SELECT timezone,to_char(d,'YYYY-MM-DD') AS today,
      ${day(from)}::date::timestamp AT TIME ZONE timezone AS start,
      (${day(to)}::date+1)::timestamp AT TIME ZONE timezone AS end,
      (d-6)::timestamp AT TIME ZONE timezone AS recent,
      (d+1)::timestamp AT TIME ZONE timezone AS tomorrow FROM company`;
  if (from && !day(from)) result.start = new Date(from);
  if (to && !day(to)) result.end = new Date(Date.parse(to) + 1);
  if (result.start && result.end && result.start >= result.end)
    throw new ApiException('VALIDATION_FAILED', 400);
  return result;
}

export function durationFilter(
  query: TeamCallQueryDto | TelephonyCallQueryDto,
) {
  const { minDurationSeconds: gte, maxDurationSeconds: lte } = query;
  if (gte !== undefined && lte !== undefined && gte > lte)
    throw new ApiException('VALIDATION_FAILED', 400);
  return gte === undefined && lte === undefined ? undefined : { gte, lte };
}

export async function reportScope(
  tx: Tx,
  context: TenantContext,
  query: TelephonyReportQueryDto,
  recordHistory = false,
) {
  const { start, end } = await calendar(tx, context.tenantId, query);
  return {
    tenantId: context.tenantId,
    actorMemberId:
      context.role === 'TENANT_ADMIN' || recordHistory
        ? query.memberId
        : context.memberId,
    actor:
      context.role === 'TENANT_ADMIN' && query.groupId
        ? groupFilter(query.groupId)
        : undefined,
    mode: query.mode,
    createdAt: { gte: start ?? undefined, lt: end ?? undefined },
  };
}

export function groupFilter(groupId: string) {
  return { OR: [{ groupId }, { group: { parentId: groupId } }] };
}

function adminGroupSql(context: TenantContext, groupId?: string) {
  return context.role === 'TENANT_ADMIN' && groupId
    ? Prisma.sql`AND actor_member_id IN (
   SELECT m.id FROM tenant_members m JOIN member_groups g ON g.tenant_id=m.tenant_id AND g.id=m.group_id
   WHERE m.tenant_id=${context.tenantId}::uuid AND (g.id=${groupId}::uuid OR g.parent_id=${groupId}::uuid)
 )`
    : Prisma.empty;
}

type Report = {
  id: string;
  displayName: string;
  groupId: string;
  groupName: string;
  parentId: string | null;
  parentName: string | null;
  since: Date;
  directSince: Date | null;
  reviewSince: Date | null;
  enabled: boolean;
};

// Each independent path has its own clock. A direct report never contributes
// a recording grant, even if it predates an overlapping group assignment.
export async function teamRoster(
  tx: Tx,
  context: TenantContext,
): Promise<Report[]> {
  if (context.role !== 'EMPLOYEE') return [];
  return tx.$queryRaw<Report[]>`
  WITH paths AS (
    SELECT m.id,m.group_id,m.supervisor_since AS start_at,m.supervisor_since AS direct_at,NULL::timestamptz AS review_at,NULL::uuid AS parent
    FROM tenant_members m JOIN tenant_members s ON s.id=m.supervisor_member_id AND s.tenant_id=m.tenant_id AND s.group_id=m.group_id
    WHERE m.tenant_id=${context.tenantId}::uuid AND s.id=${context.memberId}::uuid AND m.supervisor_since IS NOT NULL
    UNION ALL
    SELECT m.id,m.group_id,clock.start_at,NULL::timestamptz,
      CASE WHEN a.can_view_recordings THEN greatest(clock.start_at,a.recordings_granted_at) END,
      CASE WHEN g.parent_id=a.group_id THEN g.parent_id END
    FROM member_group_telephony_managers a
    JOIN member_groups g ON g.tenant_id=a.tenant_id AND a.group_id IN (g.id,g.parent_id)
    JOIN tenant_members m ON m.tenant_id=g.tenant_id AND m.group_id=g.id
    CROSS JOIN LATERAL (SELECT greatest(a.granted_at,m.group_joined_at,
      CASE WHEN g.parent_id=a.group_id THEN g.parent_linked_at END) AS start_at) clock
    WHERE a.tenant_id=${context.tenantId}::uuid AND a.member_id=${context.memberId}::uuid
  )
  SELECT m.id,coalesce(m.display_name,u.display_name) AS "displayName",g.id AS "groupId",g.name AS "groupName",
    (array_agg(p.id) FILTER(WHERE p.id IS NOT NULL))[1] AS "parentId",max(p.name) AS "parentName",
    min(paths.start_at) AS since,min(paths.direct_at) AS "directSince",min(paths.review_at) AS "reviewSince",coalesce(b.enabled,false) AS enabled
  FROM paths JOIN tenant_members m ON m.id=paths.id
  JOIN users u ON u.id=m.user_id AND u.status='ACTIVE'
  JOIN member_groups g ON g.id=paths.group_id
  LEFT JOIN member_groups p ON p.id=paths.parent
  LEFT JOIN telephony_member_bindings b ON b.tenant_id=m.tenant_id AND b.member_id=m.id
  WHERE m.tenant_id=${context.tenantId}::uuid AND m.role='EMPLOYEE' AND m.status='ACTIVE'
    AND EXISTS (SELECT 1 FROM tenant_members s JOIN users su ON su.id=s.user_id
      WHERE s.tenant_id=m.tenant_id AND s.id=${context.memberId}::uuid AND s.user_id=${context.userId}::uuid
        AND s.role='EMPLOYEE' AND s.status='ACTIVE' AND su.status='ACTIVE')
  GROUP BY m.id,u.display_name,g.id,b.enabled ORDER BY 2,1`;
}

export async function selectedReports(
  tx: Tx,
  context: TenantContext,
  query: TelephonyReportQueryDto,
) {
  const reports = (await teamRoster(tx, context)).filter(
    (m) =>
      (!query.memberId || query.memberId === m.id) &&
      (!query.groupId ||
        query.groupId === m.groupId ||
        query.groupId === m.parentId),
  );
  if (!reports.length)
    throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403, {
      message: '当前没有可查看的团队成员，请刷新通话记录。',
    });
  return reports;
}

async function reportAccess(
  tx: Tx,
  context: TenantContext,
  query: TelephonyReportQueryDto,
  team: boolean,
) {
  const reports = team ? await selectedReports(tx, context, query) : [];
  const mode = query.mode ?? 'YUNSHENG';
  const actor =
    context.role === 'TENANT_ADMIN' ? query.memberId : context.memberId;
  // 0080 includes the exact assignment instant. Group grants are strictly later.
  const join = team
    ? Prisma.sql`JOIN jsonb_to_recordset(${JSON.stringify(reports.map(({ id, since, directSince }) => ({ id, since, inclusive: directSince?.getTime() === since.getTime() })))}::jsonb)
    AS roster(id uuid,since timestamptz,inclusive boolean) ON actor_member_id=roster.id
    AND (created_at>roster.since OR (roster.inclusive AND created_at=roster.since))`
    : Prisma.empty;
  const access = team
    ? Prisma.empty
    : Prisma.sql`${actor ? Prisma.sql`AND actor_member_id=${actor}::uuid` : Prisma.empty} ${adminGroupSql(context, query.groupId)}`;
  const dates = await calendar(tx, context.tenantId, query);
  const where = Prisma.sql`${join} WHERE tenant_id=${context.tenantId}::uuid AND mode=${mode} ${access}`;
  const selected = Prisma.sql`${where}
    ${dates.start ? Prisma.sql`AND created_at>=${dates.start}` : Prisma.empty}
    ${dates.end ? Prisma.sql`AND created_at<${dates.end}` : Prisma.empty}`;
  return { reports, mode, dates, where, selected };
}

const metrics = Prisma.sql`
  count(*)::int AS total,
  count(*) FILTER(WHERE status='CONNECTED')::int AS connected,
  count(*) FILTER(WHERE status='NOT_CONNECTED')::int AS missed,
  count(*) FILTER(WHERE status='REQUESTED')::int AS requested,
  count(*) FILTER(WHERE status='ACCEPTED')::int AS accepted,
  count(*) FILTER(WHERE status='UNKNOWN')::int AS unknown,
  count(*) FILTER(WHERE status='FAILED')::int AS failed,
  count(*) FILTER(WHERE status='ENDED')::int AS ended,
  coalesce(sum(duration_seconds) FILTER(WHERE status='CONNECTED'),0)::float8 AS "connectedSeconds",
  avg(duration_seconds) FILTER(WHERE status='CONNECTED')::float8 AS "avgConnectedSeconds",
  coalesce(sum(billed_minutes),0)::float8 AS "billedMinutes"`;

type Group = CallTotalsDto & { memberId: string | null; period: string | null };
async function groups(
  tx: Tx,
  context: TenantContext,
  access: Awaited<ReturnType<typeof reportAccess>>,
  query: CallRankingQueryDto,
  granularity?: 'day' | 'month',
) {
  const period = granularity
    ? Prisma.sql`to_char(created_at AT TIME ZONE ${access.dates.timezone},${granularity === 'day' ? 'YYYY-MM-DD' : 'YYYY-MM'})`
    : Prisma.sql`NULL::text`;
  const rows = await tx.$queryRaw<Group[]>`
    SELECT actor_member_id AS "memberId", ${period} AS period, ${metrics}
    FROM telephony_calls ${access.selected}
    GROUP BY GROUPING SETS ((1,2),()) ORDER BY grouping(actor_member_id) DESC,2 DESC,1`;
  const total = rows.shift()!;
  const totals = counts(total);
  const names = new Map(access.reports.map((m) => [m.id, m.displayName]));
  if (!access.reports.length) {
    const active =
      query.includeZero === 'true' &&
      context.role === 'TENANT_ADMIN' &&
      !granularity;
    const members = await tx.tenantMember.findMany({
      where: {
        tenantId: context.tenantId,
        OR: [
          { id: { in: [...new Set(rows.map((row) => row.memberId!))] } },
          ...(active
            ? [
                {
                  id: query.memberId,
                  ...(query.groupId ? groupFilter(query.groupId) : {}),
                  telephonyBindings: {
                    some: { tenantId: context.tenantId, enabled: true },
                  },
                  status: 'ACTIVE' as const,
                  user: { status: 'ACTIVE' as const },
                },
              ]
            : []),
        ],
      },
      select: {
        id: true,
        displayName: true,
        user: { select: { displayName: true } },
      },
    });
    for (const m of members)
      names.set(m.id, m.displayName ?? m.user.displayName);
  }
  const items = rows.map((row) => ({
    ...row,
    memberId: row.memberId!,
    period: row.period ?? '',
    displayName: names.get(row.memberId!) ?? '已离职成员',
  }));
  return { items, totals, names };
}

export async function callPeriods(
  tx: Tx,
  context: TenantContext,
  query: CallPeriodQueryDto,
) {
  const access = await reportAccess(tx, context, query, query.scope === 'team');
  const { items, totals } = await groups(
    tx,
    context,
    access,
    query,
    query.granularity,
  );
  return { items, totals };
}

const empty: CallTotalsDto = {
  total: 0,
  connected: 0,
  missed: 0,
  requested: 0,
  accepted: 0,
  unknown: 0,
  failed: 0,
  ended: 0,
  connectedSeconds: 0,
  avgConnectedSeconds: null,
  billedMinutes: 0,
};

function counts(row: CallTotalsDto): CallTotalsDto {
  const {
    total,
    connected,
    missed,
    requested,
    accepted,
    unknown,
    failed,
    ended,
    connectedSeconds,
    avgConnectedSeconds,
    billedMinutes,
  } = row;
  return {
    total,
    connected,
    missed,
    requested,
    accepted,
    unknown,
    failed,
    ended,
    connectedSeconds,
    avgConnectedSeconds,
    billedMinutes,
  };
}

function rank(query: CallRankingQueryDto) {
  const field = query.sortBy ?? 'connected';
  const value = (row: MemberCallTotalsDto) =>
    field === 'rate'
      ? row.connected + row.missed
        ? row.connected / (row.connected + row.missed)
        : null
      : row[field];
  return (a: MemberCallTotalsDto, b: MemberCallTotalsDto) => {
    const x = value(a),
      y = value(b);
    if ((x === null) !== (y === null)) return x === null ? 1 : -1;
    const diff =
      typeof x === 'string'
        ? x.localeCompare(String(y), 'zh-CN')
        : Number(x) - Number(y);
    return (
      diff * (query.order === 'asc' ? 1 : -1) ||
      (!query.sortBy ? b.total - a.total : 0) ||
      a.memberId.localeCompare(b.memberId)
    );
  };
}

export async function summarizeCalls(
  tx: Tx,
  context: TenantContext,
  query: CallRankingQueryDto,
  team = false,
) {
  const access = await reportAccess(tx, context, query, team);
  const { dates, mode, reports } = access;
  const { items, totals, names } = await groups(tx, context, access, query);
  const ranked = new Map<string, MemberCallTotalsDto>();
  if (team || context.role === 'TENANT_ADMIN') {
    for (const row of items)
      ranked.set(row.memberId, {
        ...counts(row),
        memberId: row.memberId,
        displayName: row.displayName,
      });
    if (
      query.includeZero === 'true' ||
      (team && query.includeZero === undefined)
    )
      for (const [memberId, displayName] of names)
        if (
          !ranked.has(memberId) &&
          (!team ||
            query.includeZero === undefined ||
            reports.some((m) => m.id === memberId && m.enabled))
        )
          ranked.set(memberId, { ...empty, memberId, displayName });
  }
  const { timezone, today } = dates;
  const days = await tx.$queryRaw<(CallTotalsDto & { date: string })[]>`
  SELECT to_char(created_at AT TIME ZONE ${timezone},'YYYY-MM-DD') AS date, ${metrics}
  FROM telephony_calls ${access.where} AND created_at>=${dates.recent} AND created_at<${dates.tomorrow}
  GROUP BY 1`;
  const [thisMonth] = await tx.$queryRaw<
    CallTotalsDto[]
  >`SELECT ${metrics} FROM telephony_calls ${access.where}
    AND created_at>=date_trunc('month',${today}::date::timestamp) AT TIME ZONE ${timezone}
    AND created_at<(date_trunc('month',${today}::date::timestamp)+interval '1 month') AT TIME ZONE ${timezone}`;
  const trend = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(Date.parse(today) - (6 - i) * 86400000)
      .toISOString()
      .slice(0, 10);
    return days.find((day) => day.date === date) ?? { date, ...empty };
  });
  const todayMetrics = counts(trend[6]);
  return {
    overview: {
      mode,
      timezone,
      trend,
      today: todayMetrics,
      thisMonth,
      totals,
      members: [...ranked.values()].sort(rank(query)),
    },
    reports,
    selected: access.selected,
  };
}

export async function teamCallReport(
  tx: Tx,
  context: TenantContext,
  query: TeamCallQueryDto,
) {
  const { reports, selected, overview } = await summarizeCalls(
    tx,
    context,
    query,
    true,
  );
  const byId = new Map(reports.map((m) => [m.id, m]));
  const duration = durationFilter(query);
  const [page] = await tx.$queryRaw<{ ids: string[]; total: number }[]>`
   WITH filtered AS (
     SELECT telephony_calls.id,created_at FROM telephony_calls ${selected}
     ${query.status ? Prisma.sql`AND status=${query.status}` : Prisma.empty}
     ${duration?.gte !== undefined ? Prisma.sql`AND duration_seconds>=${duration.gte}` : Prisma.empty}
     ${duration?.lte !== undefined ? Prisma.sql`AND duration_seconds<=${duration.lte}` : Prisma.empty}
   )
   SELECT count(*)::int AS total,ARRAY(SELECT id FROM filtered ORDER BY created_at DESC,id DESC
     LIMIT ${query.limit} OFFSET ${(query.page - 1) * query.limit}) AS ids FROM filtered`;
  const calls = await tx.telephonyCall.findMany({
    where: { tenantId: context.tenantId, id: { in: page.ids } },
    select: {
      actorMemberId: true,
      createdAt: true,
      status: true,
      durationSeconds: true,
      billedMinutes: true,
      recordId: true,
      objectCode: true,
      fieldKey: true,
      note: true,
      recordingUrl: true,
      calleePhone: true,
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const items: TeamCallItemDto[] = calls.map(
    ({ actorMemberId, createdAt, status, durationSeconds, billedMinutes }) => ({
      memberId: actorMemberId,
      groupName: byId.get(actorMemberId)!.groupName,
      createdAt: createdAt.toISOString(),
      status,
      durationSeconds,
      billedMinutes,
    }),
  );
  const reviews = calls.map((call) => {
    const since = byId.get(call.actorMemberId)!.reviewSince;
    return since && call.createdAt > since && call.recordId ? call : null;
  });
  return {
    report: {
      ...overview,
      members: overview.members.map((m) => ({
        ...m,
        since: byId.get(m.memberId)!.since.toISOString(),
      })),
      items,
      total: page.total,
    },
    reviews,
  };
}
export async function lastMissedCalls(
  tx: Prisma.TransactionClient,
  context: TenantContext,
  query: TelephonyCallQueryDto,
) {
  if (query.recordId || query.objectCode)
    throw new ApiException('VALIDATION_FAILED', 400);
  const { tenantId, actorMemberId, createdAt } = await reportScope(
    tx,
    context,
    query,
  );
  const mode = query.mode ?? 'YUNSHENG';
  const from = createdAt.gte ?? null;
  const to = createdAt.lt ?? null;
  const duration = durationFilter(query);
  const actor = actorMemberId ?? null;
  // Pick the latest attempt BEFORE testing the end date/result. A more recent
  // successful call must suppress an old miss even outside the selected period.
  const [page] = await tx.$queryRaw<Array<{ ids: string[]; total: number }>>`
    WITH latest AS (
      SELECT DISTINCT ON (actor_member_id,callee_phone) id,status,created_at,duration_seconds
      FROM telephony_calls
      WHERE tenant_id=${tenantId}::uuid AND mode=${mode}
        ${adminGroupSql(context, query.groupId)}
        AND (${actor}::uuid IS NULL OR actor_member_id=${actor}::uuid)
        AND (${from}::timestamptz IS NULL OR created_at>=${from}::timestamptz)
      ORDER BY actor_member_id,callee_phone,created_at DESC,id DESC
    ), missed AS (
      SELECT id,created_at FROM latest WHERE status='NOT_CONNECTED'
        AND (${duration?.gte ?? null}::int IS NULL OR duration_seconds>=${duration?.gte ?? null}::int)
        AND (${duration?.lte ?? null}::int IS NULL OR duration_seconds<=${duration?.lte ?? null}::int)
        AND (${to}::timestamptz IS NULL OR created_at<${to}::timestamptz)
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
