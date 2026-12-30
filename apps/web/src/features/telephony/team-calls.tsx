import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { LoadError } from "@/features/ai-governance/view-feedback";
import { RecordingLink } from "./call-recording";
import { Button, Pagination, Skeleton } from "antd";
import { EmptyState } from "@/components/workbench/empty-state";
import { StatusTag } from "@/components/workbench/status-tag";
import { formatDateTime } from "@/features/records/record-display-value";
import {
  CALL_STATUS,
  telephonyApi,
  formatDuration,
  formatPhone,
  type TeamCallReport,
} from "./telephony-api";
import styles from "./calls-page.module.css";

export function TeamCalls({
  tenantCode,
  viewerId,
  groupId,
  data,
  page,
  limit,
  onPage,
  selectMember,
  memberId,
}: {
  tenantCode: string;
  viewerId: string;
  groupId?: string;
  data: TeamCallReport;
  page: number;
  limit: number;
  onPage: (page: number) => void;
  selectMember: (id?: string) => void;
  memberId?: string;
}) {
  const [open, setOpen] = useState(false);
  const seats = useQuery({
    queryKey: ["telephony-calls", tenantCode, "seats", viewerId, groupId],
    queryFn: () => telephonyApi.teamSeats(tenantCode, groupId),
    enabled: open,
    retry: false,
    gcTime: 0,
  });
  const review = data.items.some((item) => item.recordId);
  const names = new Map(
    data.members.map((member) => [member.memberId, member.displayName]),
  );
  const selected = memberId ? data.members[0] : undefined;
  return (
    <>
      <details
        className={styles.seats}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary>团队坐席状态（只读）</summary>
        {open &&
          (seats.isError ? (
            <LoadError error={seats.error} retry={() => void seats.refetch()} />
          ) : !seats.data ? (
            <Skeleton active title={false} paragraph={{ rows: 3 }} />
          ) : (
            <div className={styles.comparison}>
              <table aria-label="团队坐席状态">
                <thead>
                  <tr>
                    <th>成员</th>
                    <th>小组</th>
                    <th>外呼</th>
                    <th>坐席状态</th>
                    <th>主叫</th>
                  </tr>
                </thead>
                <tbody>
                  {seats.data.map((s) => (
                    <tr key={s.memberId}>
                      <td>{s.displayName}</td>
                      <td>{s.groupName}</td>
                      <td>{s.enabled ? "已启用" : "未启用"}</td>
                      <td>
                        {
                          {
                            READY: "已就绪",
                            PENDING: "待核验",
                            FAILED: "失败",
                            NONE: "未建坐席",
                          }[s.seatStatus]
                        }
                      </td>
                      <td>{s.maskedPhone || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
      </details>
      <div className={styles.teamHead}>
        <h2 className={styles.teamHeading}>外呼明细 · {data.total} 通</h2>
        {selected && (
          <div className={styles.teamScope}>
            <Button size="small" type="link" onClick={() => selectMember()}>
              全部团队成员
            </Button>
            <strong>{selected.displayName}</strong>自{" "}
            {formatDateTime(selected.since, data.timezone)} 起
          </div>
        )}
        {!memberId && (
          <div className={styles.teamScope}>
            团队成员{" "}
            {data.members.map((m) => (
              <Button
                key={m.memberId}
                type="text"
                size="small"
                onClick={() => selectMember(m.memberId)}
              >
                {m.displayName}
              </Button>
            ))}
          </div>
        )}
      </div>

      {!data.items.length ? (
        <EmptyState title="所选范围内没有外呼记录" />
      ) : (
        <div className={styles.comparison}>
          <table aria-label="团队外呼明细">
            <thead>
              <tr>
                <th>时间</th>
                <th>成员</th>
                <th>小组</th>
                <th>结果</th>
                <th data-numeric>时长</th>
                <th data-numeric>计费分钟</th>
                {review && (
                  <>
                    <th>客户与被叫</th>
                    <th>纪要与录音</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {data.items.map((item, index) => {
                const result = CALL_STATUS[item.status];
                return (
                  <tr key={`${item.memberId}-${item.createdAt}-${index}`}>
                    <td>
                      <time dateTime={item.createdAt}>
                        {formatDateTime(item.createdAt, data.timezone).slice(5)}
                      </time>
                    </td>
                    <td>{names.get(item.memberId)}</td>
                    <td>{item.groupName}</td>
                    <td>
                      <StatusTag tone={result.tone}>{result.label}</StatusTag>
                    </td>
                    <td data-numeric>
                      {formatDuration(item.durationSeconds) || "—"}
                    </td>
                    <td data-numeric>{item.billedMinutes}</td>
                    {review && (
                      <>
                        <td>
                          {item.recordId && item.objectCode ? (
                            <>
                              <Link
                                href={`/workspace/${tenantCode}/objects/${item.objectCode}/${item.recordId}`}
                              >
                                {item.recordTitle || "查看记录"}
                              </Link>
                              {item.calleePhone && (
                                <span className={styles.callee}>
                                  {formatPhone(item.calleePhone)}
                                </span>
                              )}
                            </>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td>
                          <div className={styles.review}>
                            <span>{item.note || "—"}</span>
                            <RecordingLink
                              call={{
                                mode: data.mode,
                                recordingUrl: item.recordingUrl,
                              }}
                            />
                          </div>
                        </td>
                      </>
                    )}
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
