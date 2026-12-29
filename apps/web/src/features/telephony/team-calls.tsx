import { Button, Empty, Pagination } from "antd";
import { StatusTag } from "@/components/workbench/status-tag";
import { formatDateTime } from "@/features/records/record-display-value";
import {
  CALL_STATUS,
  formatDuration,
  type TeamCallReport,
} from "./telephony-api";
import styles from "./calls-page.module.css";

export function TeamCalls({
  data,
  page,
  limit,
  onPage,
  selectMember,
  memberId,
}: {
  data: TeamCallReport;
  page: number;
  limit: number;
  onPage: (page: number) => void;
  selectMember: (id?: string) => void;
  memberId?: string;
}) {
  const names = new Map(
    data.members.map((member) => [member.memberId, member.displayName]),
  );
  const selected = memberId ? data.members[0] : undefined;
  return (
    <>
      {selected && (
        <div className={styles.recallNote}>
          <Button size="small" type="link" onClick={() => selectMember()}>
            全部直属成员
          </Button>
          <strong>{selected.displayName}</strong>自{" "}
          {formatDateTime(selected.since, data.timezone)} 起
        </div>
      )}
      {!memberId && (
        <div className={styles.insightNote}>
          直属成员{" "}
          {data.members.map((m) => (
            <Button
              key={m.memberId}
              type="link"
              size="small"
              onClick={() => selectMember(m.memberId)}
            >
              {m.displayName}
            </Button>
          ))}
        </div>
      )}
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
                        {formatDateTime(item.createdAt, data.timezone)}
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
