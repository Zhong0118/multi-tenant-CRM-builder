"use client";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { briefApi } from "@/features/daily-brief/brief-api";
import { EllipsisOutlined, PlusOutlined } from "@ant-design/icons";
import {
  Alert,
  Button,
  Dropdown,
  Form,
  Input,
  Modal,
  Pagination,
  Segmented,
  Select,
  Skeleton,
} from "antd";
import Link from "next/link";
import { CallQueueButton } from "@/features/telephony/call-queue";
import { PageHeader } from "@/components/layout/page-header";
import { sourceRecordHref } from "@/features/records/source-navigation";
import { toApiError } from "@/lib/api/api-error";
import {
  followUpApi,
  followUpQueryKeys,
  type FollowUp,
  type FollowUpStatus,
} from "./follow-up-api";
import { FollowUpDue } from "./follow-up-due";
import rows from "./follow-up-rows.module.css";
import styles from "./follow-ups.module.css";
import { OVERLAY_SIZE } from "@/components/feedback/overlay-size";
import { useToast } from "@/components/feedback/use-toast";
import { EmptyState } from "@/components/workbench/empty-state";
import { calendarDate } from "@/lib/format/due";
import { useNow } from "@/lib/format/use-now";
import { useTenantTimezone } from "./use-tenant-timezone";
import { FollowUpCompletionDialog, FollowUpSavedResult } from "./follow-up-completion";

export function FollowUpPanel({
  tenantCode,
  memberId,
  record,
  followUpId,
  listState,
  returnTo,
  onListStateChange,
  beforeList,
  assignees,
  onCompleted,
  onOpenCount,
  api = followUpApi,
}: {
  tenantCode: string;
  memberId?: string;
  record?: { id: string; objectCode: string; canCreate: boolean };
  followUpId?: string;
  listState?: { status: FollowUpStatus; page: number };
  returnTo?: string;
  onListStateChange?: (state: { status: FollowUpStatus; page: number }) => void;
  /** Shown between the page header and the task list, such as 待联系客户. */
  beforeList?: React.ReactNode;
  /** Company administrators may hand a new task to one of these members. */
  assignees?: Array<{ id: string; displayName?: string | null }>;
  onCompleted?: () => void | Promise<void>;
  /** How many tasks are still open, whenever the 待跟进 list loads. */
  onOpenCount?: (count: number) => void;
  api?: typeof followUpApi;
}) {
  const client = useQueryClient();
  const recordId = record?.id;
  const targetRef = useRef<HTMLLIElement>(null);
  const focusedRef = useRef(false);
  const [locating, setLocating] = useState(!!followUpId);
  const [unavailable, setUnavailable] = useState(false);
  const [localStatus, setStatus] = useState<FollowUpStatus>("OPEN");
  const [localPage, setPage] = useState(1);
  const status = listState?.status ?? localStatus;
  const page = listState?.page ?? localPage;
  const changeListState = (next: { status: FollowUpStatus; page: number }) => {
    if (onListStateChange) onListStateChange(next);
    else { setStatus(next.status); setPage(next.page); }
  };
  const [composing, setComposing] = useState(false);
  const [title, setTitle] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [newAssignee, setNewAssignee] = useState<string>();
  const [completing, setCompleting] = useState<FollowUp>();
  const [cancelling, setCancelling] = useState<FollowUp>();
  const [rescheduling, setRescheduling] = useState<FollowUp>();
  const [reassigning, setReassigning] = useState<FollowUp>();
  const [assignee, setAssignee] = useState<string>();
  const recipients = useQuery({
    queryKey: ["follow-up-recipients", tenantCode, reassigning?.id],
    queryFn: () => api.recipients(tenantCode, reassigning!.id),
    enabled: !!reassigning,
  });
  const [newDate, setNewDate] = useState("");
  const [error, setError] = useState<string>();
  const canCompose = record?.canCreate;
  useEffect(() => {
    if (!recordId || !canCompose || new URLSearchParams(window.location.search).get("briefFollowup") !== "1") return;
    let active = true;
    void briefApi.suggestions(tenantCode).then((result) => {
      if (!active) return;
      const item = result.items.find((entry) => entry.recordId === recordId && entry.canFollowUp);
      if (!item) {
        setError("这条建议已失效，请返回工作台查看。");
        return;
      }
      setTitle(item.suggestedTitle);
      setDueAt(item.suggestedDue ? item.suggestedDue + "T09:00" : "");
      setComposing(true);
    }).catch((error) => {
      if (active) setError(toApiError(error).message);
    });
    return () => { active = false; };
  }, [tenantCode, recordId, canCompose]);
  const key = followUpQueryKeys.root(tenantCode);
  const query = useQuery({
    queryKey: [...key, record?.id, status, page],
    queryFn: () =>
      api.list(tenantCode, {
        recordId: record?.id,
        status,
        page,
        limit: record ? 5 : 20,
      }),
    refetchInterval: 60_000,
  });
  const openTotal = status === "OPEN" ? query.data?.total : undefined;
  useEffect(() => {
    if (openTotal !== undefined) onOpenCount?.(openTotal);
  }, [openTotal, onOpenCount]);
  useEffect(() => {
    if (!followUpId || !recordId) return;
    const targetKey = followUpQueryKeys.root(tenantCode);
    let active = true;
    focusedRef.current = false;
    void (async () => {
      try {
        // The list endpoint applies current actor access; never infer visibility from the URL.
        for (const candidate of ["OPEN", "DONE", "CANCELLED"] as const) {
          for (let candidatePage = 1; active; candidatePage++) {
            const result = await client.fetchQuery({
              queryKey: [...targetKey, recordId, candidate, candidatePage],
              queryFn: () =>
                api.list(tenantCode, {
                  recordId,
                  status: candidate,
                  page: candidatePage,
                  limit: 5,
                }),
            });
            if (!active) return;
            setUnavailable(false);
            if (result.items.some((item) => item.id === followUpId)) {
              setStatus(candidate);
              setPage(candidatePage);
              setLocating(false);
              return;
            }
            if (candidatePage * result.limit >= result.total) break;
          }
        }
        if (active) {
          setUnavailable(true);
          setLocating(false);
        }
      } catch {
        if (active) {
          setError("无法定位跟进事项，请刷新页面重试。");
          setLocating(false);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [followUpId, recordId, tenantCode, api, client]);
  useEffect(() => {
    if (
      !focusedRef.current &&
      !locating &&
      query.data?.items.some((item) => item.id === followUpId)
    ) {
      focusedRef.current = true;
      targetRef.current?.focus();
      targetRef.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [locating, query.data, followUpId]);
  const refresh = () => {
    setError(undefined);
    return client.invalidateQueries({ queryKey: key, refetchType: "all" });
  };
  const fail = (caught: unknown) => {
    const failure = toApiError(caught);
    setError(`${failure.message}（请求编号：${failure.requestId}）`);
  };
  const toast = useToast();
  const timeZone = useTenantTimezone(tenantCode, api);
  const now = useNow();
  const create = useMutation({
    mutationFn: () =>
      api.create(tenantCode, {
        objectCode: record!.objectCode,
        recordId: record!.id,
        title: title.trim(),
        dueAt: new Date(dueAt).toISOString(),
        ...(newAssignee ? { assigneeMemberId: newAssignee } : {}),
      }),
    onSuccess: () => {
      toast.success(`已安排「${title.trim()}」`);
      setTitle("");
      setDueAt("");
      setNewAssignee(undefined);
      setStatus("OPEN");
      setPage(1);
      return refresh();
    },
    onError: fail,
  });
  const update = useMutation({
    mutationFn: ({
      task,
      ...change
    }: {
      task: FollowUp;
      assigneeMemberId?: string;
      status?: "CANCELLED";
      dueAt?: string;
    }) => api.update(tenantCode, task.id, { version: task.version, ...change }),
    onSuccess: (_saved, { task, ...change }) => {
      setRescheduling(undefined);
      setReassigning(undefined);
      if (change.status === "CANCELLED") {
        toast.success(`已取消「${task.title}」`);
      } else if (change.dueAt) {
        toast.success(`「${task.title}」已改期`);
      } else if (change.assigneeMemberId) {
        toast.success(`已转交「${task.title}」`);
      }
      return refresh();
    },
    onError: (caught) => {
      fail(caught);
      return client.invalidateQueries({ queryKey: key, refetchType: "all" });
    },
  });
  const validDate = (value: string) =>
    !!value && Number.isFinite(new Date(value).getTime());
  // The list is already in due order, so the page only needs dividing lines.
  const today = calendarDate(new Date(now), timeZone);
  const items = query.data?.items ?? [];
  const groups: { key: string; label?: string; items: FollowUp[] }[] =
    record || status !== "OPEN"
      ? [{ key: "all", items }]
      : [
          {
            key: "overdue",
            label: "已逾期",
            items: items.filter((task) => isLate(task, now)),
          },
          {
            key: "today",
            label: "今日",
            items: items.filter(
              (task) =>
                !isLate(task, now) &&
                calendarDate(task.dueAt, timeZone) === today,
            ),
          },
          {
            key: "later",
            label: "以后",
            items: items.filter(
              (task) =>
                !isLate(task, now) && calendarDate(task.dueAt, timeZone) !== today,
            ),
          },
        ].filter((group) => group.items.length);
  const row = (task: FollowUp) => (
    <li
      key={task.id}
      ref={task.id === followUpId ? targetRef : undefined}
      tabIndex={task.id === followUpId ? -1 : undefined}
      className={rows.row}
    >
      <strong className={rows.title}>{task.title}</strong>
      {record ? (
        <span className={rows.source}>
          事项负责人：{task.assigneeName ?? "成员"}
        </span>
      ) : (
        <Link
          className={rows.source}
          href={sourceRecordHref(
            tenantCode,
            task.objectCode,
            task.recordId,
            returnTo,
            task.id,
          )}
        >
          {task.recordTitle} <span>· {task.objectName}</span>
        </Link>
      )}
      <FollowUpDue
        dueAt={task.dueAt}
        timeZone={timeZone}
        now={now}
        settled={task.status !== "OPEN"}
      />
      {task.status === "OPEN" && task.canManage && (
        <div className={rows.actions}>
          <Button
            size="small"
            disabled={update.isPending || !!completing}
            onClick={() => setCompleting(task)}
          >
            完成
          </Button>
          <Dropdown
            trigger={["click"]}
            placement="bottomRight"
            menu={{
              items: [
                {
                  key: "reschedule",
                  label: "改期",
                  disabled: update.isPending,
                  onClick: () => {
                    setRescheduling(task);
                    setNewDate(toLocalInput(task.dueAt));
                  },
                },
                {
                  key: "reassign",
                  label: "转交",
                  onClick: () => {
                    setReassigning(task);
                    setAssignee(undefined);
                  },
                },
                { type: "divider" },
                {
                  key: "cancel",
                  label: "取消跟进",
                  danger: true,
                  disabled: update.isPending,
                  onClick: () => setCancelling(task),
                },
              ],
            }}
          >
            <Button
              size="small"
              type="text"
              aria-label={`更多操作 ${task.title}`}
              icon={<EllipsisOutlined aria-hidden />}
            />
          </Dropdown>
        </div>
      )}
      {task.status === "DONE" && task.completionResult ? (
        <div className={rows.note}>
          <FollowUpSavedResult
            result={task.completionResult}
            timeZone={timeZone}
          />
        </div>
      ) : null}
    </li>
  );
  return (
    <section
      className={record ? `${styles.panel} ${styles.embedded}` : `${styles.panel} ${styles.page}`}
      aria-label={record ? "下一步跟进" : "我的跟进待办"}
    >
      {record ? (
        <h2 className={styles.srOnly}>下一步跟进</h2>
      ) : (
        <PageHeader
          title="跟进待办"
          count={query.data?.total}
          description="只列出分配给你、且你有权查看的事项。"
        />
      )}
      {beforeList}
      {error && (
        <Alert
          type="error"
          showIcon
          title={error}
          closable
          onClose={() => setError(undefined)}
        />
      )}
      {locating && <p role="status">正在查找跟进事项…</p>}
      {unavailable && (
        <Alert type="warning" title="该跟进事项不存在或当前无权查看。" />
      )}
      <div className={styles.toolbar}>
      <Segmented
          size={record ? "small" : "middle"}
          aria-label="跟进状态"
          value={status}
          options={[
            { label: <StatusCount label="待跟进" count={query.data?.openCount} />, value: "OPEN" },
            { label: <StatusCount label="已逾期" count={query.data?.overdueCount} warn />, value: "OVERDUE" },
            { label: "已完成", value: "DONE" },
            { label: "已取消", value: "CANCELLED" },
          ]}
          onChange={(value) => {
            changeListState({ status: value as FollowUpStatus, page: 1 });
          }}
        />
        {!record && memberId && query.data && !query.isError && (status === "OPEN" || status === "OVERDUE") && (
          <CallQueueButton
            tenantCode={tenantCode}
            memberId={memberId}
            tasks={query.data.items}
            timeZone={timeZone}
            returnTo={returnTo}
          />
        )}
        {record?.canCreate && !composing ? (
          <Button size="small" icon={<PlusOutlined aria-hidden />} onClick={() => setComposing(true)} aria-expanded={false}>
            安排跟进
          </Button>
        ) : null}
      </div>
      {record?.canCreate && composing && (
        <Form
          layout="vertical"
          className={styles.composer}
          onFinish={() => create.mutate()}
        >
          <Form.Item label="跟进事项" htmlFor="follow-up-title">
            <Input
              autoFocus
              id="follow-up-title"
              placeholder="例如：确认客户反馈"
              maxLength={200}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </Form.Item>
          <Form.Item label="下次跟进时间（本地时间）" htmlFor="follow-up-date">
            <Input
              id="follow-up-date"
              type="datetime-local"
              value={dueAt}
              onChange={(e) => setDueAt(e.target.value)}
            />
          </Form.Item>
          {assignees?.length ? (
            <Form.Item label="交给" htmlFor="follow-up-assignee">
              <Select
                id="follow-up-assignee"
                aria-label="交给"
                allowClear
                showSearch
                optionFilterProp="label"
                placeholder="我自己"
                value={newAssignee}
                onChange={(next?: string) => setNewAssignee(next)}
                options={assignees.map((member) => ({
                  value: member.id,
                  label: member.displayName ?? "未设置姓名",
                }))}
              />
            </Form.Item>
          ) : null}
          <Button
            type="primary"
            htmlType="submit"
            loading={create.isPending}
            disabled={!title.trim() || !validDate(dueAt)}
          >
            安排跟进
          </Button>
          <Button onClick={() => setComposing(false)} disabled={create.isPending}>收起表单</Button>
        </Form>
      )}
      {query.isLoading && <Skeleton active paragraph={{ rows: 2 }} />}
      {query.isError && (
        <Alert
          type="error"
          title="待办暂时无法加载"
          action={<Button onClick={() => void query.refetch()}>重试</Button>}
        />
      )}
      {query.data?.items.length === 0 && (
        <EmptyState
          title={
            status === "OVERDUE"
              ? "目前没有逾期事项"
              : status === "OPEN"
                ? record
                  ? "暂无待跟进"
                  : "暂无待跟进事项，从业务记录详情安排下一步。"
                : "暂无记录"
          }
        />
      )}
      <div className={`${rows.listing} ${rows.flat}`}>
        {groups.map((group) => (
          <section key={group.label ?? "all"} aria-label={group.label}>
            {group.label ? (
              <h2 className={rows.group} data-group={group.key}>
                {group.label}
              </h2>
            ) : null}
            <ul className={rows.rows}>{group.items.map(row)}</ul>
          </section>
        ))}
      </div>
      {query.data && query.data.total > query.data.limit && (
        <Pagination
          size="small"
          current={page}
          total={query.data.total}
          pageSize={query.data.limit}
          showSizeChanger={false}
          onChange={(nextPage) => changeListState({ status, page: nextPage })}
        />
      )}
      {completing ? <FollowUpCompletionDialog tenantCode={tenantCode} task={completing} api={api} onCompleted={onCompleted} onClose={() => setCompleting(undefined)} /> : null}
      <Modal
        open={Boolean(cancelling)}
        title="取消这项跟进？"
        okText="确认取消"
        cancelText="保留"
        okButtonProps={{ danger: true }}
        width={OVERLAY_SIZE.confirm}
        onCancel={() => setCancelling(undefined)}
        onOk={() => {
          if (cancelling) update.mutate({ task: cancelling, status: "CANCELLED" });
          setCancelling(undefined);
        }}
      >
        取消后仍保留在已取消记录中。
      </Modal>
      <Modal
        title="转交跟进事项"
        open={!!reassigning}
        onCancel={() => setReassigning(undefined)}
        okText="确认转交"
        cancelText="取消"
        confirmLoading={update.isPending}
        okButtonProps={{ disabled: !assignee }}
        onOk={() => {
          if (reassigning && assignee)
            update.mutate({ task: reassigning, assigneeMemberId: assignee });
        }}
      >
        <p>仅可转交给当前有权查看和更新该记录的在职成员。</p>
        {recipients.error && (
          <Alert type="error" title={toApiError(recipients.error).message} />
        )}
        <Select
          aria-label="接手成员"
          style={{ width: "100%" }}
          value={assignee}
          onChange={setAssignee}
          loading={recipients.isFetching}
          options={recipients.data?.map((m) => ({
            label: m.displayName,
            value: m.id,
          }))}
        />
      </Modal>
      <Modal
        title="调整跟进时间"
        open={!!rescheduling}
        onCancel={() => setRescheduling(undefined)}
        okText="保存时间"
        cancelText="取消"
        confirmLoading={update.isPending}
        okButtonProps={{ disabled: !validDate(newDate) }}
        onOk={() => {
          if (rescheduling && validDate(newDate))
            update.mutate({
              task: rescheduling,
              dueAt: new Date(newDate).toISOString(),
            });
        }}
      >
        <Form layout="vertical">
          <Form.Item label="新的跟进时间（本地时间）" htmlFor="reschedule-date">
            <Input
              id="reschedule-date"
              type="datetime-local"
              value={newDate}
              onChange={(e) => setNewDate(e.target.value)}
            />
          </Form.Item>
        </Form>
      </Modal>
    </section>
  );
}
function isLate(task: FollowUp, now: number) {
  return new Date(task.dueAt).getTime() < now;
}

function toLocalInput(value: string) {
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}

function StatusCount({ label, count, warn = false }: { label: string; count?: number; warn?: boolean }) {
  return (
    <span className={styles.statusCount}>
      {label}
      {count ? <span className={warn ? styles.countWarn : styles.count}>{count}</span> : null}
    </span>
  );
}
