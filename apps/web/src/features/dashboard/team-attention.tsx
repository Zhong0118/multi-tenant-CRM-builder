"use client";

import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Skeleton } from "antd";
import Link from "next/link";

import { MemberIdentity } from "@/components/identity/member-identity";
import { teamActivityApi } from "@/features/team-activity/team-activity";

import styles from "./team-attention.module.css";

/**
 * What the team needs an administrator for today, from the same team-activity
 * numbers as 团队动态: follow-ups and tasks past due right now, and who has not
 * written today's report. Every number links to where it can be acted on.
 */
export function TeamAttention({
  tenantCode,
  api = teamActivityApi,
}: {
  tenantCode: string;
  api?: typeof teamActivityApi;
}) {
  const query = useQuery({
    queryKey: ["workspace", tenantCode, "team-activity", { preset: "today" }],
    queryFn: () => api.summarize(tenantCode, { preset: "today" }),
    refetchInterval: 120_000,
  });
  const teamHref = `/workspace/${tenantCode}/team`;

  if (query.isLoading) {
    return (
      <section
        className={`${styles.panel} ${styles.padded}`}
        aria-label="团队待处理"
      >
        <Skeleton active paragraph={{ rows: 3 }} title={false} />
      </section>
    );
  }
  if (query.isError || !query.data) {
    return (
      <section
        className={`${styles.panel} ${styles.padded}`}
        aria-label="团队待处理"
      >
        <Alert
          type="error"
          showIcon
          title="团队待处理暂时无法加载"
          action={
            <Button size="small" onClick={() => void query.refetch()}>
              重试
            </Button>
          }
        />
      </section>
    );
  }

  const data = query.data;
  const active = data.members.filter((member) => member.status === "ACTIVE");
  const noReport = active.filter((member) => member.reportsWritten === 0);
  const behind = active
    .map((member) => ({
      member,
      late: member.followUpsOverdue + member.tasksOverdue,
    }))
    .filter((row) => row.late > 0)
    .sort((a, b) => b.late - a.late)
    .slice(0, 5);

  const figures = [
    ["跟进已逾期", data.totals.followUpsOverdue, "danger"],
    ["任务已逾期", data.totals.tasksOverdue, "danger"],
    ["未交今日日报", noReport.length, "warning"],
    ["今日完成的跟进和任务", data.totals.followUpsDone + data.totals.tasksDone],
  ] as const;

  return (
    <section className={styles.panel} aria-label="团队待处理">
      <h2 className={styles.srOnly}>团队待处理</h2>
      <ul className={styles.counts}>
        {figures.map(([label, value, tone]) => (
          <li key={label}>
            <Link href={teamHref}>
              <span>{label}</span>
              <strong data-tone={value ? tone : undefined}>{value}</strong>
            </Link>
          </li>
        ))}
      </ul>
      <div className={styles.foot}>
        {behind.length ? (
          <>
            <span>逾期较多</span>
            <ol className={styles.behind} aria-label="逾期较多的成员">
              {behind.map(({ member }) => (
                <li key={member.memberId}>
                  <MemberIdentity
                    size="sm"
                    member={{
                      id: member.memberId,
                      displayName: member.name,
                      status: member.status,
                    }}
                  />
                  <span className={styles.late}>
                    {[
                      member.followUpsOverdue &&
                        `跟进 ${member.followUpsOverdue}`,
                      member.tasksOverdue && `任务 ${member.tasksOverdue}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </li>
              ))}
            </ol>
          </>
        ) : (
          <p>目前没有成员有逾期的跟进或任务。</p>
        )}
        <span className={styles.meta}>
          {data.today} · {active.length} 位在职成员
        </span>
        <Link href={teamHref}>团队动态</Link>
      </div>
    </section>
  );
}
