"use client";

import {
  Button,
  Checkbox,
  Dropdown,
  Skeleton,
  DatePicker,
  Pagination,
  Segmented,
  Select,
  Table,
} from "antd";
import { useQuery, useMutation } from "@tanstack/react-query";
import dayjs from "dayjs";
import Link from "next/link";
import { TelephonyGroupFilter } from "./telephony-group-filter";
import { useState } from "react";

import { Page, PageToolbar } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { EmptyState } from "@/components/workbench/empty-state";
import { StatusTag } from "@/components/workbench/status-tag";
import { LoadError } from "@/features/ai-governance/view-feedback";
import { formatDateTime } from "@/features/records/record-display-value";

import {
  DownloadOutlined,
  EllipsisOutlined,
  PhoneOutlined,
} from "@ant-design/icons";
import { TeamCalls } from "./team-calls";
import { CallInsights, Periods, Ranking } from "./call-insights";
import { MySeat } from "./my-seat";
import { useWorkspacePhone, type PhoneIntent } from "./phone-workspace";
import { useTelephonyRuntime } from "./use-telephony";
import { RecordingLink, RecordingNote, recordingHref } from "./call-recording";
import {
  CALL_STATUS,
  displayCallStatus,
  OPEN_STATUSES,
  formatDuration,
  formatPhone,
  telephonyApi,
  type TelephonyCall,
  type TelephonyCallQuery,
  type TelephonyRuntime,
  type TelephonyReportQuery,
} from "./telephony-api";
import styles from "./calls-page.module.css";

const LIMIT = 20;
const RESULTS = [
  "REQUESTED",
  "LAST_MISSED",
  "CONNECTED",
  "NOT_CONNECTED",
  "FAILED",
  "UNKNOWN",
  "ACCEPTED",
  "ENDED",
] as const;

interface Filters {
  groupId?: string;
  mode?: TelephonyCallQuery["mode"];
  memberId?: string;
  status?: TelephonyCallQuery["status"];
  minDurationSeconds?: number;
  from?: string;
  to?: string;
}

function callbackTarget(
  call: TelephonyCall,
  runtime?: TelephonyRuntime,
): PhoneIntent | null {
  const { calleePhone, objectCode, recordId, fieldKey } = call;
  if (
    !call.canAnnotate ||
    !calleePhone ||
    !runtime?.available ||
    runtime.mode !== call.mode
  )
    return null;
  if (call.unlinked)
    return runtime.allowManual ? { manualPhone: calleePhone } : null;
  if (!recordId || !objectCode || !fieldKey) return null;
  return {
    objectCode,
    recordId,
    fieldKey,
    recordTitle: call.recordTitle ?? "业务记录",
    values: { [fieldKey]: calleePhone },
  };
}

/**
 * Every call made through the company line, newest first. Employees see their
 * own; administrators everyone's, with a member filter.
 */
export function CallsPage({
  tenantCode,
  memberId,
  isAdmin,
}: {
  tenantCode: string;
  memberId: string;
  isAdmin: boolean;
}) {
  const phone = useWorkspacePhone();
  const runtime = useTelephonyRuntime(tenantCode);
  const [filters, setFilters] = useState<Filters>({});
  const [view, setView] = useState("mine");
  const canSupervise = !isAdmin && runtime.data?.hasDirectReports;
  const team = !!canSupervise && view === "team";
  const [datesOpen, setDatesOpen] = useState(false);
  const [tab, setTab] = useState("通话明细");
  const ranking = tab === "外呼排行" && (team || isAdmin);
  const details = tab !== "日/月统计" && !ranking;
  const [sort, setSort] = useState<TelephonyReportQuery>({
    sortBy: "total",
    order: "desc",
    includeZero: "false",
  });
  const reviewing = !team && filters.status === "LAST_MISSED";
  const mode = filters.mode ?? runtime.data?.mode ?? "YUNSHENG";
  const ready = !!runtime.data || runtime.isError;
  const action = (call: TelephonyCall) => {
    if (!phone) return null;
    let label;
    if (call.canManageCall && OPEN_STATUSES.has(call.status))
      label = "处理通话";
    else if (
      call.canManageCall &&
      call.mode === "YUNSHENG" &&
      call.status === "ENDED"
    )
      label = "查看 / 补查";
    else if (call.canAnnotate)
      label =
        call.unlinked && runtime.data?.allowManual
          ? "关联 / 纪要"
          : call.note
            ? "查看纪要"
            : "写纪要";
    else if (isAdmin) label = "详情";
    else return null;
    const target = reviewing ? callbackTarget(call, runtime.data) : null;
    return (
      <span className={styles.actions}>
        {target && (
          <Button type="link" size="small" onClick={() => phone.open(target)}>
            回访
          </Button>
        )}
        <Button
          size="small"
          type="link"
          onClick={() => phone.open({ resumeId: call.id })}
        >
          {label}
        </Button>
      </span>
    );
  };
  const [page, setPage] = useState(1);
  const query: TelephonyCallQuery = {
    mode,
    page,
    limit: LIMIT,
    groupId: filters.groupId,
    memberId: filters.memberId,
    status: filters.status,
    dateFrom: filters.from,
    dateTo: filters.to,
    minDurationSeconds: filters.minDurationSeconds,
  };
  const calls = useQuery({
    queryKey: ["telephony-calls", tenantCode, memberId, query],
    queryFn: () => telephonyApi.calls(tenantCode, query),
    enabled: ready && !team && details,
  });
  const members = useQuery({
    queryKey: ["telephony-members", tenantCode, memberId, filters.groupId],
    queryFn: () => telephonyApi.members(tenantCode, filters.groupId),
    enabled: isAdmin,
  });
  const filter = (next: Filters) => {
    setFilters(next);
    setPage(1);
  };
  const filtered =
    filters.minDurationSeconds ||
    filters.groupId ||
    filters.memberId ||
    filters.status ||
    filters.from ||
    filters.to;
  const recordHref = (call: TelephonyCall) =>
    call.objectCode && call.recordId
      ? `/workspace/${tenantCode}/objects/${call.objectCode}/${call.recordId}`
      : null;
  const data = calls.data;
  // An empty column keeps its place but gives its width to the others.
  const recorded = !!data?.items.some(recordingHref);
  const noted = !!data?.items.some((call) => call.note);
  const scope = {
    mode,
    groupId: query.groupId,
    memberId: query.memberId,
    dateFrom: query.dateFrom,
    dateTo: query.dateTo,
  };
  const reportScope = ranking ? { ...scope, ...sort } : scope;
  const summary = useQuery({
    queryKey: ["telephony-calls", tenantCode, "summary", memberId, reportScope],
    queryFn: () => telephonyApi.summary(tenantCode, reportScope),
    enabled: ready && !team,
    retry: false,
  });
  const teamQuery = {
    ...reportScope,
    page,
    limit: LIMIT,
    status:
      details && filters.status !== "LAST_MISSED" ? filters.status : undefined,
    minDurationSeconds: details ? filters.minDurationSeconds : undefined,
  };
  const direct = useQuery({
    queryKey: ["telephony-calls", tenantCode, "team", memberId, teamQuery],
    queryFn: () => telephonyApi.team(tenantCode, teamQuery),
    enabled: team,
    retry: false,
    gcTime: 0,
  });
  const report = team ? direct : summary;
  const overview = report.data;
  const today = overview?.trend.at(-1)?.date;
  const now = dayjs(today);
  const monday = now.subtract((now.day() + 6) % 7, "day");
  const presets: [string, dayjs.Dayjs, dayjs.Dayjs][] = [
    ["今日", now, now],
    ["昨日", now.subtract(1, "day"), now.subtract(1, "day")],
    ["近 7 天", now.subtract(6, "day"), now],
    ["本周", monday, now],
    ["上周", monday.subtract(7, "day"), monday.subtract(1, "day")],
    ["本月", now.startOf("month"), now],
    [
      "上月",
      now.subtract(1, "month").startOf("month"),
      now.startOf("month").subtract(1, "day"),
    ],
  ];
  const download = useMutation({
    mutationFn: () => telephonyApi.exportCalls(tenantCode, query),
    onSuccess: (blob) => {
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "通话明细.csv";
      link.click();
      URL.revokeObjectURL(url);
    },
  });
  const selectStatus = (status: Filters["status"]) => {
    setTab("通话明细");
    filter({
      ...filters,
      status,
      minDurationSeconds:
        status === "LAST_MISSED" ? undefined : filters.minDurationSeconds,
    });
  };
  const selectMember = (memberId?: string) => {
    setTab("通话明细");
    filter({
      ...filters,
      memberId,
      status: undefined,
      minDurationSeconds: undefined,
    });
  };

  return (
    <Page width="full" className={styles.page}>
      <PageHeader
        title="通话记录"
        status={
          mode === "MOCK" ? (
            <StatusTag tone="warning">模拟话单</StatusTag>
          ) : runtime.data && mode !== runtime.data.mode ? (
            <StatusTag>真实话单</StatusTag>
          ) : null
        }
        extra={
          <>
            {runtime.data?.enabled && (
              <MySeat tenantCode={tenantCode} runtime={runtime.data} />
            )}
            {phone && runtime.data?.allowManual && (
              <Button
                type="primary"
                icon={<PhoneOutlined />}
                onClick={() => phone.open("manual")}
              >
                手动拨号
                {mode !== runtime.data.mode &&
                  (runtime.data.mode === "MOCK"
                    ? " · 模拟线路"
                    : " · 真实线路")}
              </Button>
            )}
          </>
        }
        count={!details ? undefined : team ? direct.data?.total : data?.total}
        description={
          team
            ? "仅统计授权生效后的外呼。录音与纪要还需质检授权及当前记录和号码列的读取权限。"
            : isAdmin
              ? undefined
              : "只显示你拨出的电话。"
        }
      />
      <PageToolbar
        ariaLabel="通话筛选"
        end={
          <Dropdown
            trigger={["click"]}
            placement="bottomRight"
            menu={{
              selectable: true,
              selectedKeys: [mode],
              onClick: ({ key }) =>
                filter({ ...filters, mode: key as Filters["mode"] }),
              items: [
                {
                  key: "line",
                  type: "group",
                  label: "话单类型",
                  children: [
                    { key: "YUNSHENG", label: "真实话单" },
                    { key: "MOCK", label: "模拟话单" },
                  ],
                },
              ],
            }}
          >
            <Button
              className={styles.more}
              aria-label="更多"
              icon={<EllipsisOutlined />}
            />
          </Dropdown>
        }
        start={
          <>
            {canSupervise && (
              <Segmented
                aria-label="查看范围"
                value={view}
                options={[
                  { label: "我的通话", value: "mine" },
                  { label: "团队通话", value: "team" },
                ]}
                onChange={(value) => {
                  setView(value);
                  setTab("通话明细");
                  filter({
                    ...filters,
                    groupId: undefined,
                    memberId: undefined,
                    status: undefined,
                  });
                }}
              />
            )}
            {(isAdmin || team) && (
              <TelephonyGroupFilter
                admin={isAdmin}
                tenantCode={tenantCode}
                groups={runtime.data?.teamGroups}
                value={filters.groupId}
                onChange={(groupId) =>
                  filter({ ...filters, groupId, memberId: undefined })
                }
              />
            )}
            {isAdmin ? (
              <Select
                aria-label="按成员筛选"
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder="全部成员"
                className={styles.filter}
                popupMatchSelectWidth={false}
                value={filters.memberId}
                onChange={(value?: string) =>
                  filter({ ...filters, memberId: value })
                }
                options={(members.data?.members ?? []).map((member) => ({
                  value: member.memberId,
                  label: member.displayName,
                }))}
              />
            ) : null}
            <DatePicker.RangePicker
              aria-label="按日期筛选"
              open={datesOpen}
              onOpenChange={setDatesOpen}
              allowEmpty={[true, true]}
              presets={
                today
                  ? presets.map(([label, start, end]) => ({
                      label,
                      value: [start, end],
                    }))
                  : []
              }
              className={styles.dates}
              placeholder={["开始日期", "结束日期"]}
              value={[
                filters.from ? dayjs(filters.from) : null,
                filters.to ? dayjs(filters.to) : null,
              ]}
              onChange={(range) =>
                filter({
                  ...filters,
                  from: range?.[0]?.format("YYYY-MM-DD"),
                  to: range?.[1]?.format("YYYY-MM-DD"),
                })
              }
            />
            {filtered ? (
              <Button
                type="text"
                onClick={() => filter({ mode: filters.mode })}
              >
                清除
              </Button>
            ) : null}
          </>
        }
      />
      {report.isError ? (
        <LoadError error={report.error} retry={() => void report.refetch()} />
      ) : overview ? (
        <CallInsights
          data={overview}
          filtered={!!(filters.from || filters.to)}
          status={filters.status}
          selectStatus={selectStatus}
          trendKey={`crm-calls-trend:${tenantCode}:${memberId}`}
        />
      ) : (
        <div className={styles.insightsLoading}>
          <Skeleton active title={false} paragraph={{ rows: 3 }} />
        </div>
      )}
      <PageToolbar
        ariaLabel="通话视图"
        start={
          <>
            <Segmented
              aria-label="通话视图"
              className={styles.views}
              value={details ? "通话明细" : tab}
              options={[
                "通话明细",
                "日/月统计",
                ...(isAdmin || team ? ["外呼排行"] : []),
              ]}
              onChange={(v) => {
                setTab(v);
                filter({
                  ...filters,
                  status: undefined,
                  minDurationSeconds: undefined,
                  ...(v === "外呼排行" ? { memberId: undefined } : {}),
                });
              }}
            />
            {details && (
              <>
                <Select
                  aria-label="按结果筛选"
                  allowClear
                  placeholder="全部结果"
                  className={styles.filter}
                  popupMatchSelectWidth={false}
                  value={filters.status}
                  onChange={(value?: Filters["status"]) => selectStatus(value)}
                  options={RESULTS.filter(
                    (value) => !team || value !== "LAST_MISSED",
                  ).map((value) => ({
                    value,
                    label:
                      value === "LAST_MISSED"
                        ? "回访建议"
                        : CALL_STATUS[value].label,
                  }))}
                />

                {!reviewing && (
                  <Segmented
                    aria-label="按时长筛选"
                    className={styles.durations}
                    value={filters.minDurationSeconds ?? 0}
                    options={[
                      { label: "全部", value: 0 },
                      { label: "≥30 秒", value: 30 },
                      { label: "≥60 秒", value: 60 },
                    ]}
                    onChange={(v) =>
                      filter({ ...filters, minDurationSeconds: v || undefined })
                    }
                  />
                )}
              </>
            )}
            {ranking && (
              <Checkbox
                className={styles.zeroes}
                checked={sort.includeZero === "true"}
                onChange={(e) =>
                  setSort({
                    ...sort,
                    includeZero: e.target.checked ? "true" : "false",
                  })
                }
              >
                显示零通话坐席
              </Checkbox>
            )}
          </>
        }
        end={
          <>
            {!team && (
              <Button
                color={reviewing ? "primary" : "default"}
                variant={reviewing ? "filled" : "outlined"}
                className={styles.callback}
                aria-pressed={reviewing}
                onClick={() =>
                  selectStatus(reviewing ? undefined : "LAST_MISSED")
                }
              >
                回访建议
              </Button>
            )}
            {details && isAdmin && (
              <Button
                className={styles.export}
                aria-label="导出 CSV"
                icon={<DownloadOutlined />}
                loading={download.isPending}
                onClick={() => download.mutate()}
              >
                导出 CSV
              </Button>
            )}
          </>
        }
      />
      {download.isError && details && (
        <LoadError error={download.error} retry={() => download.mutate()} />
      )}
      {ranking && (
        <>
          <div className={styles.presets}>
            {today &&
              presets
                .filter(([name]) => name !== "近 7 天")
                .map(([name, start, end]) => (
                  <Button
                    type="text"
                    size="small"
                    key={name}
                    aria-pressed={
                      filters.from === start.format("YYYY-MM-DD") &&
                      filters.to === end.format("YYYY-MM-DD")
                    }
                    onClick={() =>
                      filter({
                        ...filters,
                        from: start.format("YYYY-MM-DD"),
                        to: end.format("YYYY-MM-DD"),
                      })
                    }
                  >
                    {name}
                  </Button>
                ))}
            <Button type="text" size="small" onClick={() => setDatesOpen(true)}>
              自定义
            </Button>
          </div>
          {overview && !report.isError && (
            <Ranking
              data={overview}
              scope={reportScope}
              sort={(field) =>
                setSort({
                  ...sort,
                  sortBy: field,
                  order:
                    sort.sortBy === field && sort.order === "desc"
                      ? "asc"
                      : "desc",
                })
              }
              selectMember={selectMember}
            />
          )}
        </>
      )}
      {tab === "日/月统计" && (
        <Periods
          key={JSON.stringify(scope)}
          tenantCode={tenantCode}
          memberId={memberId}
          scope={scope}
          team={team}
          showMember={team || isAdmin}
        />
      )}
      {details && team && direct.data && !direct.isError && (
        <TeamCalls
          tenantCode={tenantCode}
          viewerId={memberId}
          groupId={filters.groupId}
          data={direct.data}
          memberId={filters.memberId}
          page={page}
          limit={LIMIT}
          onPage={setPage}
          selectMember={selectMember}
        />
      )}
      {reviewing && (
        <p className={styles.recallNote}>
          按成员和号码去重，仅显示最后一次外呼未接通的号码。点击回访后，确认号码再拨出。
        </p>
      )}
      {team || !details ? null : calls.isError ? (
        <LoadError error={calls.error} retry={() => void calls.refetch()} />
      ) : data && !data.items.length ? (
        <EmptyState
          title={
            reviewing
              ? "当前范围没有建议回访的号码"
              : filtered
                ? "当前筛选条件下没有通话"
                : "当前线路还没有通话"
          }
        />
      ) : (
        <>
          <Table<TelephonyCall>
            className={styles.table}
            size="small"
            rowKey="id"
            loading={!ready || (calls.isFetching && !data)}
            dataSource={data?.items ?? []}
            pagination={false}
            scroll={{ x: 940 }}
            rowClassName={(call) =>
              recordHref(call) || call.unlinked ? "" : styles.restricted
            }
            columns={[
              {
                title: "时间",
                key: "time",
                width: 132,
                render: (_, call) => (
                  <time className={styles.time} dateTime={call.createdAt}>
                    {formatDateTime(call.createdAt, overview?.timezone).slice(
                      5,
                    )}
                  </time>
                ),
              },
              {
                title: "客户",
                key: "record",
                ellipsis: true,
                render: (_, call) => {
                  const href = recordHref(call);
                  return href ? (
                    <Link href={href}>{call.recordTitle}</Link>
                  ) : (
                    <span className={styles.muted}>
                      {call.unlinked ? "未关联记录" : "无权查看"}
                    </span>
                  );
                },
              },
              {
                title: "号码",
                key: "phone",
                width: 132,
                render: (_, call) => (
                  <span className={styles.phone}>
                    {formatPhone(call.calleePhone) || "—"}
                  </span>
                ),
              },
              ...(isAdmin
                ? [
                    {
                      title: "成员",
                      key: "actor",
                      width: 96,
                      ellipsis: true,
                      render: (_: unknown, call: TelephonyCall) =>
                        call.actorName,
                    },
                  ]
                : []),
              {
                title: "结果",
                key: "status",
                width: 150,
                render: (_, call) => <CallResult call={call} />,
              },
              {
                title: "时长",
                key: "duration",
                width: 96,
                align: "right",
                render: (_, call) => (
                  <span className={styles.phone}>
                    {formatDuration(call.durationSeconds) || "—"}
                  </span>
                ),
              },
              {
                title: "录音",
                key: "recording",
                width: recorded ? 166 : 64,
                render: (_, call) => <RecordingLink call={call} />,
              },
              {
                title: "纪要",
                key: "note",
                width: noted ? undefined : 64,
                ellipsis: true,
                render: (_, call) => (
                  <span title={call.note ?? undefined}>{call.note || "—"}</span>
                ),
              },
              {
                title: "操作",
                key: "actions",
                // Stays in reach when an open dock leaves the table less room.
                fixed: "right",
                width: reviewing ? 160 : 106,
                render: (_, call) => action(call),
              },
            ]}
          />
          {/* On a phone, one card per call instead of a seven-column table. */}
          <ul className={styles.cards} aria-label="通话">
            {(data?.items ?? []).map((call) => {
              const href = recordHref(call);
              return (
                <li key={call.id} className={styles.card}>
                  <div className={styles.cardHead}>
                    {href ? (
                      <Link href={href} className={styles.cardTitle}>
                        {call.recordTitle}
                      </Link>
                    ) : (
                      <span className={styles.muted}>
                        {call.unlinked ? "未关联记录" : "无权查看"}
                      </span>
                    )}
                    <time className={styles.time} dateTime={call.createdAt}>
                      {formatDateTime(call.createdAt, overview?.timezone).slice(
                        5,
                      )}
                    </time>
                  </div>
                  <div className={styles.cardMeta}>
                    <CallResult call={call} />
                    <span className={styles.phone}>
                      {[
                        formatDuration(call.durationSeconds),
                        isAdmin ? call.actorName : null,
                        formatPhone(call.calleePhone),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                    <RecordingLink call={call} />
                    {action(call)}
                  </div>
                  {call.note && <p className={styles.journal}>{call.note}</p>}
                </li>
              );
            })}
          </ul>
          <RecordingNote calls={data?.items} />
          {data && data.total > LIMIT ? (
            <Pagination
              className={styles.pager}
              size="small"
              current={page}
              pageSize={LIMIT}
              total={data.total}
              showSizeChanger={false}
              onChange={setPage}
            />
          ) : null}
        </>
      )}
    </Page>
  );
}

function CallResult({ call }: { call: TelephonyCall }) {
  const status = CALL_STATUS[displayCallStatus(call)] ?? CALL_STATUS.ENDED;
  return (
    <span className={styles.result}>
      <StatusTag tone={status.tone}>{status.label}</StatusTag>
      {call.manual && <span className={styles.muted}>手动</span>}
      {call.status === "FAILED" && call.failureReason ? (
        <span className={styles.muted} title={call.failureReason}>
          {call.failureReason}
        </span>
      ) : null}
    </span>
  );
}
