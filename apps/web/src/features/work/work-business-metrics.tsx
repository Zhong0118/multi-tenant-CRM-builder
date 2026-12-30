"use client";

import type { components } from "@crm/contracts";
import { Table } from "antd";
import { formatDashboardValue as number } from "@/features/dashboard/dashboard-value-format";
import { MemberIdentity } from "@/components/identity/member-identity";
import { InfoTip } from "@/components/workbench/info-tip";
import styles from "./work-business-metrics.module.css";

type Runtime = components["schemas"]["DashboardRuntimeDto"];
type Member = { memberId: string; name: string };
/** Uses server-evaluated values; never estimates unavailable metrics as zero. */
export function WorkBusinessMetrics({
  data,
  members,
}: {
  data?: Runtime;
  members?: Member[];
}) {
  if (!data?.widgets.length) return null;
  const widgets = data.widgets.filter((w) => w.type === "METRIC");
  if (!widgets.length) return null;
  const source = `按所选${members ? "时段" : "日报日期"}和管理员配置，直接统计业务表记录，无需另记沟通活动。`;
  const caveat = `${
    members
      ? "按成员归属汇总，未指定归属的记录不计入。"
      : "仅统计当前有权查看的数据。"
  }状态、业务日期或负责人改变时，历史日期的结果也可能变化。`;
  return (
    <section
      className={styles.section}
      data-compact={members ? undefined : ""}
      aria-label="业务表自动统计"
    >
      <div className={styles.head}>
        <h3>业务表</h3>
        <span>自动统计</span>
        {members ? null : (
          <InfoTip label="业务表统计说明">
            {source}
            {caveat}
          </InfoTip>
        )}
      </div>
      {members ? <p>{source}</p> : null}
      <dl className={styles.metrics}>
        {widgets.map((widget) => (
          <div key={widget.id}>
            <dt>{widget.title}</dt>
            <dd>
              {widget.state === "READY" && widget.type === "METRIC" ? (
                number(widget.data.value, widget.data.format)
              ) : (
                <span className={styles.unavailable}>暂不可用</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {members ? (
        <Table<Member>
          aria-label="成员业务统计"
          rowKey="memberId"
          size="small"
          dataSource={members}
          pagination={
            members.length > 20
              ? { pageSize: 20, showSizeChanger: false }
              : false
          }
          scroll={{ x: "max-content" }}
          columns={[
            {
              title: "成员",
              key: "member",
              fixed: "left",
              width: 160,
              render: (_, member) => (
                <MemberIdentity
                  member={{ id: member.memberId, displayName: member.name }}
                />
              ),
            },
            ...widgets.map((widget) => ({
              title: widget.title,
              key: widget.id,
              width: 140,
              render: (_: unknown, member: Member) =>
                widget.state === "READY" && widget.type === "METRIC" ? (
                  number(
                    widget.data.members?.find(
                      (row) => row.memberId === member.memberId,
                    )?.value ?? 0,
                    widget.data.format,
                  )
                ) : (
                  <span className={styles.unavailable}>暂不可用</span>
                ),
            })),
          ]}
        />
      ) : null}
      {members ? <p>{caveat}</p> : null}
    </section>
  );
}
