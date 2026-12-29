"use client";

import { Button, Empty, Pagination, Segmented, Tooltip } from "antd";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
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

function Trend({ days }: { days: Report["trend"] }) {
  const [minutes, setMinutes] = useState(false);
  const max = Math.max(
    1,
    ...days.map((day) => (minutes ? day.billedMinutes : day.total)),
  );
  return (
    <details className={styles.trend} open>
      <summary>近 7 天趋势</summary>
      <div className={styles.legend}>
        <Segmented
          size="small"
          aria-label="趋势指标"
          value={minutes ? "计费分钟" : "通话次数"}
          options={["通话次数", "计费分钟"]}
          onChange={(v) => setMinutes(v === "计费分钟")}
        />
        {!minutes && <span>呼叫总数 / 已接通</span>}
      </div>
      <div className={styles.series}>
        {days.map((day) => (
          <div key={day.date}>
            <span>
              {minutes ? day.billedMinutes : day.total + " / " + day.connected}
            </span>
            <div className={styles.bars}>
              <i
                style={{
                  height:
                    (100 * (minutes ? day.billedMinutes : day.total)) / max +
                    "%",
                }}
              />
              {!minutes && (
                <i style={{ height: (100 * day.connected) / max + "%" }} />
              )}
            </div>
            <time dateTime={day.date}>{day.date.slice(5)}</time>
          </div>
        ))}
      </div>
    </details>
  );
}

export function CallInsights({
  data,
  status,
  selectStatus,
  filtered,
}: {
  data: Report;
  status: Result;
  selectStatus: (s: Result) => void;
  filtered: boolean;
}) {
  const { totals } = data;
  function toggle(s: Result) {
    selectStatus(status === s ? undefined : s);
  }
  return (
    <section className={styles.insights} aria-label="通话统计">
      <div className={styles.metrics}>
        {columns.map(([field, label]) => {
          if (field === "missed") return null;
          const content = (
            <>
              <span>{label}</span>
              <strong>今日 {value(data.today, field)}</strong>
              <span>本月 {value(data.thisMonth, field)}</span>
              <span>
                {filtered ? "所选" : "全部"} <b>{value(totals, field)}</b>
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
      <div className={styles.insightNote}>
        <span>
          {data.timezone} · {filtered ? "所选日期" : "全部日期"} ·
          结果和时长仅筛选明细
        </span>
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
      </div>
      <Trend days={data.trend} />
    </section>
  );
}

function cells(row: CallTotals) {
  return columns.map(([field]) => <td key={field}>{value(row, field)}</td>);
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
  if (!data.members.length) return <Empty description="当前范围没有坐席数据" />;
  function heading(field: Sort, label: string) {
    const active = scope.sortBy === field;
    return (
      <th
        key={field}
        aria-sort={
          active ? (scope.order === "asc" ? "ascending" : "descending") : "none"
        }
      >
        <button type="button" onClick={() => sort(field)}>
          {label} {active ? (scope.order === "asc" ? "↑" : "↓") : "↕"}
        </button>
      </th>
    );
  }
  return (
    <div className={styles.comparison}>
      <table aria-label="外呼排行">
        <thead>
          <tr>
            {heading("displayName", "成员")}
            {columns.map(([field, label]) => heading(field, label))}
          </tr>
        </thead>
        <tbody>
          {data.members.map((row, i) => (
            <tr key={row.memberId}>
              <th scope="row">
                {i + 1}{" "}
                <Button
                  size="small"
                  type="link"
                  onClick={() => selectMember(row.memberId)}
                >
                  {row.displayName}
                </Button>
              </th>
              {cells(row)}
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
        <p>正在加载统计…</p>
      ) : (
        <>
          <div className={styles.comparison}>
            <table aria-label="日月统计">
              <thead>
                <tr>
                  <th>周期</th>
                  {showMember && <th>成员</th>}
                  {columns.map(([key, label]) => (
                    <th key={key}>{label}</th>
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
          {!data.items.length && <Empty description="当前范围没有通话" />}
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
