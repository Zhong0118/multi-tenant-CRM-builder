"use client";

import { Button, Skeleton, Tooltip } from "antd";
import { useQuery } from "@tanstack/react-query";
import { formatDateTime } from "@/features/records/record-display-value";
import {
  CALL_STATUS,
  telephonyApi,
  type CallTotals,
  type TelephonyReportQuery,
  type TelephonyCallQuery,
  type TelephonySummary,
  type TeamCallReport,
} from "./telephony-api";
import styles from "./calls-page.module.css";

type Result = TelephonyCallQuery["status"];
type Props = {
  tenantCode: string;
  memberId: string;
  isAdmin: boolean;
  scope: TelephonyReportQuery;
  status: Result;
  selectStatus: (status: Result) => void;
  selectMember: (memberId: string) => void;
};

function rate(totals: CallTotals) {
  const known = totals.connected + totals.missed;
  return known ? ((totals.connected / known) * 100).toFixed(1) + "%" : "—";
}

function talkTime(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours
    ? hours + " 小时 " + minutes + " 分"
    : minutes
      ? minutes + " 分 " + (seconds % 60) + " 秒"
      : seconds + " 秒";
}

export function CallInsights({
  tenantCode,
  memberId,
  isAdmin,
  scope,
  status,
  selectStatus,
  selectMember,
}: Props) {
  // Clicking a result only narrows the detail list. Keep the denominator stable.
  const summary = useQuery({
    queryKey: ["telephony-calls", tenantCode, "summary", memberId, scope],
    queryFn: () => telephonyApi.summary(tenantCode, scope),
    retry: false,
  });
  if (summary.isError)
    return (
      <div role="alert" className={styles.recallNote}>
        暂时无法加载通话统计
        <Button type="link" onClick={() => void summary.refetch()}>
          重试
        </Button>
      </div>
    );
  if (!summary.data)
    return <Skeleton active title={false} paragraph={{ rows: 2 }} />;
  return (
    <CallMetrics
      data={summary.data}
      scope={scope}
      status={status}
      selectStatus={selectStatus}
      selectMember={selectMember}
      showMembers={isAdmin}
    />
  );
}

export function CallMetrics({
  data,
  scope,
  status,
  selectStatus,
  selectMember,
  showMembers,
}: Pick<Props, "scope" | "status" | "selectStatus" | "selectMember"> & {
  data: TelephonySummary | TeamCallReport;
  showMembers: boolean;
}) {
  const { members, totals, mode } = data;
  const direct = "items" in data;
  function metric(label: string, value: number, result: Result) {
    return (
      <button
        type="button"
        aria-pressed={status === result}
        onClick={() => selectStatus(status === result ? undefined : result)}
      >
        <span>{label}</span>
        <strong>{value.toLocaleString("zh-CN")}</strong>
      </button>
    );
  }
  const other = [
    ["REQUESTED", totals.requested],
    ["ACCEPTED", totals.accepted],
    ["FAILED", totals.failed],
    ["ENDED", totals.ended],
  ] as const;
  return (
    <section className={styles.insights} aria-label="通话统计">
      <div className={styles.metrics}>
        {metric(
          mode === "MOCK" ? "模拟外呼" : "真实外呼",
          totals.total,
          undefined,
        )}
        {metric("已接通", totals.connected, "CONNECTED")}
        {metric("未接通", totals.missed, "NOT_CONNECTED")}
        <Tooltip title="接通率 = 已接通 ÷（已接通 + 未接通）。尚无明确结果时不计算。">
          <div tabIndex={0}>
            <span>接通率</span>
            <strong>{rate(totals)}</strong>
          </div>
        </Tooltip>
        <div>
          <span>接通总时长</span>
          <strong>{talkTime(totals.connectedSeconds)}</strong>
        </div>
        {metric("待核实", totals.unknown, "UNKNOWN")}
      </div>
      <div className={styles.insightNote}>
        <span>
          {!scope.dateFrom && !scope.dateTo ? "全部日期" : "所选日期"} ·
          结果筛选仅影响下方明细
        </span>
        {other.map(
          ([result, count]) =>
            count > 0 && (
              <button
                key={result}
                type="button"
                aria-pressed={status === result}
                onClick={() =>
                  selectStatus(result === status ? undefined : result)
                }
              >
                {CALL_STATUS[result].label} {count}
              </button>
            ),
        )}
      </div>
      {showMembers && !scope.memberId && members.length > 0 && (
        <details className={styles.team} open={direct}>
          <summary>成员表现 · {members.length} 人</summary>
          <div className={styles.comparison}>
            <table aria-label="成员通话表现">
              <thead>
                <tr>
                  <th>成员</th>
                  {direct && <th>直属生效时间</th>}
                  <th>外呼</th>
                  <th>已接通</th>
                  <th>未接通</th>
                  <th>接通率</th>
                  <th>接通总时长</th>
                  <th>待核实</th>
                </tr>
              </thead>
              <tbody>
                {members.map((row) => (
                  <tr key={row.memberId}>
                    <th scope="row">
                      <button
                        type="button"
                        onClick={() => selectMember(row.memberId)}
                      >
                        {row.displayName}
                      </button>
                    </th>
                    {"since" in row && typeof row.since === "string" && (
                      <td>{formatDateTime(row.since)}</td>
                    )}
                    <td>{row.total}</td>
                    <td>{row.connected}</td>
                    <td>{row.missed}</td>
                    <td>
                      <span className={styles.rate}>
                        {row.connected + row.missed > 0 && (
                          <meter
                            min={0}
                            max={row.connected + row.missed}
                            value={row.connected}
                            aria-label={row.displayName + "接通率"}
                          />
                        )}
                        {rate(row)}
                      </span>
                    </td>
                    <td>{talkTime(row.connectedSeconds)}</td>
                    <td>{row.unknown}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
}
