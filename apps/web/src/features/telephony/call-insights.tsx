"use client";

import {
  CaretDownOutlined,
  CaretUpOutlined,
  DownOutlined,
  InfoCircleOutlined,
  RightOutlined,
} from "@ant-design/icons";
import { Button, Pagination, Segmented, Skeleton, Tooltip } from "antd";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { EmptyState } from "@/components/workbench/empty-state";
import { LoadError } from "@/features/ai-governance/view-feedback";
import {
  CALL_STATUS,
  formatDuration,
  telephonyApi,
  type CallTotals,
  type TelephonyReportQuery,
  type TelephonyCallQuery,
  type TelephonySummary,
  type TeamCallReport,
} from "./telephony-api";
import styles from "./calls-page.module.css";

type Result = TelephonyCallQuery["status"];
type Sort = NonNullable<TelephonyReportQuery["sortBy"]>;
type Report = TelephonySummary | TeamCallReport;
const columns = [
  ["total", "呼叫总数"],
  ["connected", "已接通"],
  ["missed", "未接通"],
  ["rate", "接通率"],
  ["connectedSeconds", "实际时长"],
  ["avgConnectedSeconds", "平均时长"],
  ["billedMinutes", "计费分钟"],
] as const;

function value(row: CallTotals, field: (typeof columns)[number][0]) {
  if (field === "rate") {
    const known = row.connected + row.missed;
    return known ? ((row.connected * 100) / known).toFixed(1) + "%" : "—";
  }
  const n = row[field];
  if (n === null) return "—";
  if (field === "avgConnectedSeconds")
    return formatDuration(Math.round(n)) || "0 秒";
  if (field === "connectedSeconds") {
    const seconds = Math.round(n);
    const parts = [
      Math.floor(seconds / 3600),
      Math.floor(seconds / 60) % 60,
      seconds % 60,
    ];
    return parts.map((v) => String(v).padStart(2, "0")).join(":");
  }
  return n.toLocaleString("zh-CN");
}

/** One bar per day: its height is the total, its dark part the answered calls. */
function Trend({ days, minutes }: { days: Report["trend"]; minutes: boolean }) {
  const max = Math.max(
    1,
    ...days.map((day) => (minutes ? day.billedMinutes : day.total)),
  );
  return (
    <div className={styles.series}>
      {days.map((day) => {
        const count = minutes ? day.billedMinutes : day.total;
        const text = minutes
          ? `${day.date.slice(5)}，计费分钟 ${count}`
          : `${day.date.slice(5)}，呼叫总数 ${count}，已接通 ${day.connected}`;
        return (
          <Tooltip key={day.date} title={text} trigger={["hover", "click"]}>
            <div role="img" aria-label={text}>
              <span>{count}</span>
              <div className={styles.bars}>
                <i
                  data-part={minutes ? undefined : "total"}
                  style={{ height: (100 * count) / max + "%" }}
                />
                {!minutes && (
                  <i style={{ height: (100 * day.connected) / max + "%" }} />
                )}
              </div>
              <time dateTime={day.date}>{day.date.slice(5)}</time>
            </div>
          </Tooltip>
        );
      })}
    </div>
  );
}

/** Open on a computer and closed on a phone until the member chooses. */
function readTrendOpen(key: string) {
  try {
    const saved = window.localStorage.getItem(key);
    if (saved) return saved === "open";
  } catch {
    // Storage is blocked: fall back to the default for this screen.
  }
  return !window.matchMedia("(max-width: 767px)").matches;
}

export function CallInsights({
  data,
  status,
  selectStatus,
  filtered,
  trendKey,
}: {
  data: Report;
  status: Result;
  selectStatus: (s: Result) => void;
  filtered: boolean;
  /** Where this member's choice to show the trend is kept on this device. */
  trendKey: string;
}) {
  const { totals } = data;
  const [open, setOpen] = useState(() => readTrendOpen(trendKey));
  const [minutes, setMinutes] = useState(false);
  const [allMetrics, setAllMetrics] = useState(false);
  function toggle(s: Result) {
    selectStatus(status === s ? undefined : s);
  }
  function toggleTrend() {
    setOpen(!open);
    try {
      window.localStorage.setItem(trendKey, open ? "closed" : "open");
    } catch {
      // The choice still holds until the page is left.
    }
  }
  return (
    <section className={styles.insights} aria-label="通话统计">
      <div className={styles.metrics} data-all={allMetrics || undefined}>
        {columns.map(([field, label]) => {
          if (field === "missed") return null;
          const content = (
            <>
              <span>{label}</span>
              <strong>
                <small>今日</small> {value(data.today, field)}
              </strong>
              <span className={styles.periods}>
                <span>本月 {value(data.thisMonth, field)}</span>
                <span>
                  {filtered ? "所选" : "全部"} <b>{value(totals, field)}</b>
                </span>
              </span>
            </>
          );
          if (field === "total" || field === "connected") {
            const result = field === "connected" ? "CONNECTED" : undefined;
            return (
              <button
                type="button"
                key={field}
                aria-pressed={status === result}
                onClick={() => toggle(result)}
              >
                {content}
              </button>
            );
          }
          return field === "rate" ? (
            <Tooltip
              key={field}
              title="已接通 ÷（已接通 + 未接通）。尚无明确结果时不计算。"
            >
              <div tabIndex={0}>{content}</div>
            </Tooltip>
          ) : (
            <div key={field}>{content}</div>
          );
        })}
      </div>
      <div className={styles.trendHead}>
        <button type="button" aria-expanded={open} onClick={toggleTrend}>
          {open ? <DownOutlined /> : <RightOutlined />} 近 7 天趋势
        </button>
        {open && (
          <>
            <Segmented
              size="small"
              aria-label="趋势指标"
              value={minutes ? "计费分钟" : "通话次数"}
              options={["通话次数", "计费分钟"]}
              onChange={(v) => setMinutes(v === "计费分钟")}
            />
            {!minutes && (
              <span className={styles.legend}>
                <i data-part="total" />
                呼叫总数
                <i />
                已接通
              </span>
            )}
          </>
        )}
        <button
          type="button"
          className={styles.moreMetrics}
          aria-expanded={allMetrics}
          onClick={() => setAllMetrics(!allMetrics)}
        >
          {allMetrics ? "收起指标" : "全部指标"}
        </button>
        <span className={styles.scope}>
          {(
            [
              ["NOT_CONNECTED", totals.missed],
              ["UNKNOWN", totals.unknown],
              ["REQUESTED", totals.requested],
              ["ACCEPTED", totals.accepted],
              ["FAILED", totals.failed],
              ["ENDED", totals.ended],
            ] as const
          ).map(
            ([result, n]) =>
              n > 0 && (
                <button
                  key={result}
                  type="button"
                  aria-pressed={status === result}
                  onClick={() => toggle(result)}
                >
                  {CALL_STATUS[result].label} {n}
                </button>
              ),
          )}
          <span>
            {data.timezone} · {filtered ? "所选日期" : "全部日期"}
          </span>
          <Tooltip
            title="结果和时长仅筛选明细，不影响上方指标"
            trigger={["hover", "focus", "click"]}
          >
            <button type="button" aria-label="统计范围说明">
              <InfoCircleOutlined />
            </button>
          </Tooltip>
        </span>
      </div>
      {open && <Trend days={data.trend} minutes={minutes} />}
    </section>
  );
}

function cells(row: CallTotals) {
  return columns.map(([field]) => (
    <td key={field} data-numeric>
      {value(row, field)}
    </td>
  ));
}
export function Ranking({
  data,
  scope,
  sort,
  selectMember,
}: {
  data: Report;
  scope: TelephonyReportQuery;
  sort: (field: Sort) => void;
  selectMember: (id: string) => void;
}) {
  if (!data.members.length) return <EmptyState title="当前范围没有坐席数据" />;
  function heading(field: Sort, label: string) {
    const active = scope.sortBy === field;
    return (
      <th
        key={field}
        data-numeric={field === "displayName" ? undefined : true}
        aria-sort={
          active ? (scope.order === "asc" ? "ascending" : "descending") : "none"
        }
      >
        <button type="button" onClick={() => sort(field)}>
          {label}
          {active && scope.order === "asc" ? (
            <CaretUpOutlined aria-hidden />
          ) : (
            <CaretDownOutlined aria-hidden />
          )}
        </button>
      </th>
    );
  }
  const most = Math.max(1, ...data.members.map((row) => row.total));
  return (
    <div className={styles.comparison} data-ranking>
      <table aria-label="外呼排行">
        <thead>
          <tr>
            <th data-numeric>序号</th>
            {heading("displayName", "成员")}
            {columns.map(([field, label]) => heading(field, label))}
          </tr>
        </thead>
        <tbody>
          {data.members.map((row, i) => (
            <tr key={row.memberId}>
              <td data-numeric>{i + 1}</td>
              <th scope="row">
                <Button
                  size="small"
                  type="link"
                  onClick={() => selectMember(row.memberId)}
                >
                  {row.displayName}
                </Button>
              </th>
              {columns.map(([field]) => (
                <td key={field} data-numeric>
                  {field === "total" && (
                    <span className={styles.share} aria-hidden>
                      <i style={{ width: (100 * row.total) / most + "%" }} />
                    </span>
                  )}
                  {value(row, field)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Periods({
  tenantCode,
  memberId,
  scope,
  team,
  showMember,
}: {
  tenantCode: string;
  memberId: string;
  scope: TelephonyReportQuery;
  team: boolean;
  showMember: boolean;
}) {
  const [granularity, setGranularity] = useState<"day" | "month">("day");
  const [page, setPage] = useState(1);
  const query = {
    ...scope,
    granularity,
    scope: team ? ("team" as const) : undefined,
  };
  const periods = useQuery({
    queryKey: ["telephony-calls", tenantCode, "periods", memberId, query],
    queryFn: () => telephonyApi.periods(tenantCode, query),
    retry: false,
    gcTime: 0,
  });
  const data = periods.data;
  const size = 20;
  return (
    <>
      <Segmented
        aria-label="统计周期"
        className={styles.granularity}
        value={granularity}
        options={[
          { label: "按日", value: "day" },
          { label: "按月", value: "month" },
        ]}
        onChange={(v) => {
          setPage(1);
          setGranularity(v === "day" ? "day" : "month");
        }}
      />
      {periods.isError ? (
        <LoadError error={periods.error} retry={() => void periods.refetch()} />
      ) : !data ? (
        <Skeleton active title={false} paragraph={{ rows: 6 }} />
      ) : (
        <>
          <div className={styles.comparison}>
            <table aria-label="日月统计">
              <thead>
                <tr>
                  <th>周期</th>
                  {showMember && <th>成员</th>}
                  {columns.map(([key, label]) => (
                    <th key={key} data-numeric>
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.items.slice((page - 1) * size, page * size).map((row) => (
                  <tr key={row.period + row.memberId}>
                    <th scope="row">{row.period}</th>
                    {showMember && <td>{row.displayName}</td>}
                    {cells(row)}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={showMember ? 2 : 1}>全量合计</th>
                  {cells(data.totals)}
                </tr>
              </tfoot>
            </table>
          </div>
          {!data.items.length && <EmptyState title="当前范围没有通话" />}
          {data.items.length > size && (
            <Pagination
              size="small"
              className={styles.pager}
              pageSize={size}
              showSizeChanger={false}
              total={data.items.length}
              current={page}
              onChange={setPage}
            />
          )}
        </>
      )}
    </>
  );
}
