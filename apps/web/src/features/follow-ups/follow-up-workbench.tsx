"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { sourceRecordHref } from "@/features/records/source-navigation";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Skeleton } from "antd";
import { useContext, useState } from "react";
import {
  WorkspaceMemberContext,
  useAiFeature,
} from "@/features/ai-governance/access";
import { briefApi } from "@/features/daily-brief/brief-api";
import {
  AttentionList,
  BriefSuggestions,
} from "@/features/daily-brief/workbench-brief";
import {
  followUpApi,
  followUpQueryKeys,
  type FollowUpWorkbench,
  type FollowUpWorkbenchItem,
} from "./follow-up-api";
import { TodayGoals } from "@/features/work/today-goals";
import { TaskActions } from "@/features/work/task-actions";
import { PendingContacts } from "./pending-contacts";
import { FollowUpCompletionDialog } from "./follow-up-completion";
import { describeDue } from "@/lib/format/due";
import { useNow } from "@/lib/format/use-now";
import {
  workApi,
  workKeys,
  type WorkApi,
  type WorkTaskPage,
} from "@/features/work/work-api";
import styles from "./follow-ups.module.css";

const OPEN_TASKS = { scope: "mine", status: "OPEN", limit: 5 } as const;

const BUCKETS = [
  { key: "overdue", label: "已逾期" },
  { key: "today", label: "今日" },
  { key: "upcoming", label: "近期" },
] as const;

/**
 * The employee-home Personal Follow-up Workbench (§9).
 *
 * It is a fixed block, not a published Dashboard widget: personal execution data
 * must not depend on an administrator configuring anything. Completion goes
 * through the ordinary versioned Follow-up PATCH — there is no home-page write
 * shortcut — and a failure here never breaks the Dashboard below it.
 */
export function PersonalFollowUpWorkbench({
  tenantCode,
  api = followUpApi,
  work = workApi,
  showGoals = true,
}: {
  tenantCode: string;
  api?: typeof followUpApi;
  work?: WorkApi;
  showGoals?: boolean;
}) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const source = `${pathname}${search ? `?${search}` : ""}`;
  const [completing, setCompleting] = useState<FollowUpWorkbenchItem>();

  const query = useQuery({
    queryKey: followUpQueryKeys.workbench(tenantCode),
    queryFn: () => api.workbench(tenantCode),
    refetchInterval: 60_000,
  });
  const tasks = useQuery({
    queryKey: workKeys.tasks(tenantCode, OPEN_TASKS),
    queryFn: () => work.listTasks(tenantCode, OPEN_TASKS),
    refetchInterval: 60_000,
  });
  const now = useNow();
  const memberId = useContext(WorkspaceMemberContext);
  const allowed = useAiFeature("daily_brief");
  const rules = useQuery({
    queryKey: [...followUpQueryKeys.root(tenantCode), "brief", memberId],
    queryFn: () => briefApi.list(tenantCode),
    enabled: !!memberId,
    refetchInterval: 60_000,
  });
  const brief = rules.isError ? undefined : rules.data;

  const data: FollowUpWorkbench | undefined = query.data;
  const hasAttention = brief?.groups.some(
    (group) => group.key !== "overdue" && group.total > 0,
  );
  const hasItems =
    data !== undefined &&
    BUCKETS.some((bucket) => data.preview[bucket.key].length > 0);
  const quiet =
    data !== undefined &&
    !hasItems &&
    !data.pendingContacts.count &&
    tasks.isSuccess &&
    tasks.data.total === 0;
  return (
    <section
      className={styles.agenda}
      data-testid="personal-follow-up-workbench"
      aria-label="我的跟进"
      data-quiet={quiet || undefined}
    >
      <header className={styles.agendaHead}>
        <h2>今天要处理</h2>
        {data ? (
          <ul className={styles.agendaCounts} aria-label="跟进待办数量">
            <li>
              待跟进
              <strong data-testid="workbench-count-all">
                {data.counts.allOpen}
              </strong>
            </li>
            <li data-tone={data.counts.overdue ? "danger" : undefined}>
              逾期跟进
              <strong data-testid="workbench-count-overdue">
                {data.counts.overdue}
              </strong>
            </li>
            <li data-tone={data.counts.today ? "warning" : undefined}>
              今日跟进
              <strong data-testid="workbench-count-today">
                {data.counts.today}
              </strong>
            </li>
            <li>
              未来 7 天
              <strong data-testid="workbench-count-upcoming">
                {data.counts.upcoming}
              </strong>
            </li>
          </ul>
        ) : null}
        <span className={styles.agendaLinks}>
          <Link href={`/workspace/${tenantCode}/follow-ups`}>查看全部跟进</Link>
          <Link href={`/workspace/${tenantCode}/work`}>任务与日报</Link>
        </span>
      </header>
      {showGoals && memberId && (
        <TodayGoals tenantCode={tenantCode} memberId={memberId} />
      )}
      {allowed &&
        memberId &&
        brief &&
        brief.groups.some((group) => group.total > 0) && (
          <BriefSuggestions
            key={tenantCode + memberId + brief.localDate}
            tenantCode={tenantCode}
            memberId={memberId}
            localDate={brief.localDate}
            timezone={brief.timezone}
            hasCandidates={brief.groups.some((group) => group.total > 0)}
          />
        )}
      {query.isLoading && <Skeleton active paragraph={{ rows: 2 }} />}
      {query.isError && (
        <Alert
          type="error"
          title="跟进事项暂时无法加载"
          action={
            <Button
              data-testid="workbench-retry"
              onClick={() => void query.refetch()}
            >
              重试
            </Button>
          }
        />
      )}
      {query.isError && !data && (
        <MyOpenTasks tenantCode={tenantCode} now={now} query={tasks} work={work} />
      )}
      {data && quiet ? (
        <p className={styles.workbenchEmpty}>
          今天没有需要处理的跟进事项，也没有进行中的任务。
        </p>
      ) : null}
      {data && !quiet ? (
        <div
          className={styles.agendaBody}
          data-wide={
            (!data.pendingContacts.count && !hasAttention) || undefined
          }
        >
          <div className={styles.agendaColumn}>
            <h3 className={styles.agendaColumnTitle}>跟进</h3>
            {!hasItems && (
              <p className={styles.workbenchEmpty}>
                今天没有需要处理的跟进事项
              </p>
            )}
            {BUCKETS.map((bucket) => {
              const items = data.preview[bucket.key];
              if (!items.length) return null;
              return (
                <section
                  key={bucket.key}
                  className={styles.bucket}
                  data-testid={`workbench-bucket-${bucket.key}`}
                  aria-label={bucket.label}
                >
                  <h4 className={styles.bucketTitle}>{bucket.label}</h4>
                  <ul className={styles.list}>
                    {items.map((task) => {
                      const due = describeDue(task.dueAt, data.timezone, now);
                      return (
                        <li
                          key={task.id}
                          className={styles.task}
                          data-testid={`workbench-item-${task.id}`}
                        >
                          <div className={styles.taskBody}>
                            <div className={styles.taskTitle}>
                              <strong>{task.title}</strong>
                            </div>
                            <Link
                              data-testid={`workbench-link-${task.id}`}
                              href={sourceRecordHref(
                                tenantCode,
                                task.objectCode,
                                task.recordId,
                                source,
                                task.id,
                              )}
                            >
                              {task.recordTitle}{" "}
                              <span className={styles.muted}>
                                · {task.objectName}
                              </span>
                            </Link>
                          </div>
                          <time
                            dateTime={task.dueAt}
                            title={due.full}
                            className={styles.due}
                            data-tone={due.tone}
                          >
                            {/今天|明天/.test(due.label)
                              ? null
                              : formatTenantDue(task.dueAt, data.timezone)}
                            <span>{due.label}</span>
                          </time>
                          {task.canManage && (
                            <div className={styles.actions}>
                              <Button
                                size="small"
                                data-testid={`workbench-complete-${task.id}`}
                                disabled={!!completing}
                                onClick={() => setCompleting(task)}
                              >
                                完成
                              </Button>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>
          <div className={styles.agendaColumn}>
            <MyOpenTasks
              tenantCode={tenantCode}
              timeZone={data.timezone}
              now={now}
              query={tasks}
              work={work}
            />
          </div>
          {data.pendingContacts.count || hasAttention ? (
            <div className={styles.agendaColumn}>
              <PendingContacts tenantCode={tenantCode} data={data} />
              {hasAttention && brief && (
                <AttentionList tenantCode={tenantCode} data={brief} />
              )}
            </div>
          ) : null}
        </div>
      ) : null}
      {memberId && rules.isLoading && (
        <Skeleton active paragraph={{ rows: 1 }} />
      )}
      {rules.isError && (
        <Alert
          type="error"
          title="关注清单加载失败"
          action={<Button onClick={() => void rules.refetch()}>重试</Button>}
        />
      )}
      {(quiet || !data) && hasAttention && brief && (
        <AttentionList tenantCode={tenantCode} data={brief} />
      )}
      {completing ? (
        <FollowUpCompletionDialog
          tenantCode={tenantCode}
          task={completing}
          api={api}
          onClose={() => setCompleting(undefined)}
        />
      ) : null}
    </section>
  );
}

/** My open work tasks, the late ones first; a failure stays inside this block. */
function MyOpenTasks({
  tenantCode,
  timeZone,
  now,
  query,
  work,
}: {
  tenantCode: string;
  timeZone?: string;
  now: number;
  query: ReturnType<typeof useQuery<WorkTaskPage>>;
  work: WorkApi;
}) {
  const open = (query.data?.items ?? [])
    .filter((task) => task.status === "OPEN")
    .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
  const total = query.data?.total ?? 0;
  return (
    <section className={styles.bucket} aria-label="我的任务">
      <h3 className={styles.agendaColumnTitle}>
        我的任务
        {total ? <span className={styles.muted}>{total} 项进行中</span> : null}
      </h3>
      {query.isError ? (
        <Alert
          type="error"
          title="任务暂时无法加载"
          action={
            <Button size="small" onClick={() => void query.refetch()}>
              重试
            </Button>
          }
        />
      ) : query.isLoading ? (
        <Skeleton active paragraph={{ rows: 1 }} title={false} />
      ) : open.length === 0 ? (
        <p className={styles.workbenchEmpty}>没有进行中的任务</p>
      ) : (
        <ul className={styles.list}>
          {open.slice(0, OPEN_TASKS.limit).map((task) => {
            const due = timeZone
              ? describeDue(task.dueAt, timeZone, now)
              : undefined;
            return (
              <li key={task.id} className={styles.task}>
                <div className={styles.taskBody}>
                  <div className={styles.taskTitle}>
                    <Link href={`/workspace/${tenantCode}/work#task-${task.id}`}>
                      <strong>{task.title}</strong>
                    </Link>
                  </div>
                  <span className={styles.muted}>
                    {task.createdByMemberId === task.assigneeMemberId
                      ? "自己的计划"
                      : `${task.createdByName} 安排`}
                  </span>
                </div>
                <time
                  dateTime={task.dueAt}
                  title={due?.full}
                  className={styles.due}
                  data-tone={due?.tone}
                >
                  <span>
                    {due?.label ??
                      new Date(task.dueAt).toLocaleString("zh-CN", {
                        timeZone: "UTC",
                      }) + " UTC"}
                  </span>
                </time>
                <TaskActions
                  task={task}
                  tenantCode={tenantCode}
                  api={work}
                  preview
                />
              </li>
            );
          })}
        </ul>
      )}
      {total > OPEN_TASKS.limit ? (
        <Link
          className={styles.workbenchAll}
          href={`/workspace/${tenantCode}/work`}
        >
          还有 {total - OPEN_TASKS.limit} 项，去任务与日报
        </Link>
      ) : null}
    </section>
  );
}

/**
 * Due times are rendered in the tenant's timezone, never the browser's: the
 * buckets were computed on the tenant calendar, so a locally-formatted time
 * could contradict the section it appears in.
 */
function formatTenantDue(value: string, timeZone: string): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(value));
}
