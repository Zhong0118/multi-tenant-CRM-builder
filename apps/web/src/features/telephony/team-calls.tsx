"use client";

import { Button, Empty, Pagination, Skeleton } from "antd";
import { useQuery } from "@tanstack/react-query";
import { StatusTag } from "@/components/workbench/status-tag";
import { LoadError } from "@/features/ai-governance/view-feedback";
import { formatDateTime } from "@/features/records/record-display-value";
import { CallMetrics } from "./call-insights";
import {
  CALL_STATUS,
  formatDuration,
  telephonyApi,
  type TeamCallQuery,
  type TelephonyCallQuery,
  type TelephonyReportQuery,
} from "./telephony-api";
import styles from "./calls-page.module.css";

export function TeamCalls({
  tenantCode,
  memberId,
  scope,
  status,
  page,
  limit,
  onPage,
  selectStatus,
  selectMember,
}: {
  tenantCode: string;
  memberId: string;
  scope: TelephonyReportQuery;
  status: TeamCallQuery["status"];
  page: number;
  limit: number;
  onPage: (page: number) => void;
  selectStatus: (status: TelephonyCallQuery["status"]) => void;
  selectMember: (memberId?: string) => void;
}) {
  const query = { ...scope, status, page, limit };
  const report = useQuery({
    queryKey: ["telephony-calls", tenantCode, "team", memberId, query],
    queryFn: () => telephonyApi.team(tenantCode, query),
    gcTime: 0,
    retry: false,
  });
  if (report.isError)
    return (
      <LoadError error={report.error} retry={() => void report.refetch()} />
    );
  const data = report.data;
  if (!data) return <Skeleton active paragraph={{ rows: 3 }} />;
  const names = new Map(
    data.members.map((member) => [member.memberId, member.displayName]),
  );
  const selected = scope.memberId ? data.members[0] : undefined;
  return (
    <>
      {selected && (
        <div className={styles.recallNote}>
          <Button size="small" type="link" onClick={() => selectMember()}>
            全部直属成员
          </Button>
          <strong>{selected.displayName}</strong>自{" "}
          {formatDateTime(selected.since)} 起
        </div>
      )}
      <CallMetrics
        data={data}
        scope={scope}
        status={status}
        selectMember={selectMember}
        selectStatus={selectStatus}
        showMembers
      />
      <h2 className={styles.teamHeading}>外呼明细 · {data.total} 通</h2>
      {!data.items.length ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="所选范围内没有外呼记录"
        />
      ) : (
        <div className={styles.comparison}>
          <table aria-label="直属团队外呼明细">
            <thead>
              <tr>
                <th>时间</th>
                <th>成员</th>
                <th>结果</th>
                <th>时长</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item, index) => {
                const result = CALL_STATUS[item.status];
                return (
                  <tr key={index}>
                    <td>
                      <time dateTime={item.createdAt}>
                        {formatDateTime(item.createdAt)}
                      </time>
                    </td>
                    <td>{names.get(item.memberId)}</td>
                    <td>
                      <StatusTag tone={result.tone}>{result.label}</StatusTag>
                    </td>
                    <td>{formatDuration(item.durationSeconds) || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data.total > limit && (
        <Pagination
          className={styles.pager}
          size="small"
          current={page}
          pageSize={limit}
          total={data.total}
          showSizeChanger={false}
          onChange={onPage}
        />
      )}
    </>
  );
}
