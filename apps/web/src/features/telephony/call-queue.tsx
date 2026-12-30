"use client";

import { PhoneOutlined } from "@ant-design/icons";
import {
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Alert, Button } from "antd";
import Link from "next/link";

import { useToast } from "@/components/feedback/use-toast";
import { DueLabel } from "@/components/workbench/due-label";
import {
  followUpApi,
  followUpQueryKeys,
  type FollowUp,
} from "@/features/follow-ups/follow-up-api";
import type { RecordSummary } from "@/features/objects/object-types";
import { recordApi } from "@/features/records/record-api";
import { sourceRecordHref } from "@/features/records/source-navigation";
import { toApiError } from "@/lib/api/api-error";
import { useNow } from "@/lib/format/use-now";
import { useWorkspacePhone } from "./phone-workspace";
import { UNAVAILABLE_REASON } from "./telephony-api";
import { useTelephonyRuntime } from "./use-telephony";
import styles from "./telephony.module.css";

// Keep the order of this page stable even as completing a task refreshes the list.
// No numbers are copied into the queue. Each step reads its record on demand.
export interface CallQueue {
  tasks: FollowUp[];
  index: number;
  timeZone: string;
  returnTo?: string;
}

export function CallQueueButton({
  tenantCode,
  memberId,
  tasks,
  timeZone,
  returnTo,
}: Omit<CallQueue, "index"> & { tenantCode: string; memberId: string }) {
  const phone = useWorkspacePhone();
  const runtime = useTelephonyRuntime(tenantCode, undefined, undefined, {
    enabled: !!phone,
  });
  if (!phone) return null;
  const active = phone.intent;
  if (active && typeof active === "object" && "tasks" in active)
    return (
      <Button icon={<PhoneOutlined />} onClick={() => phone.minimize(false)}>
        继续回访 · {active.index + 1}/{active.tasks.length}
      </Button>
    );

  const own = tasks.filter(
    (task) =>
      task.assigneeMemberId === memberId &&
      task.canManage &&
      task.status === "OPEN",
  );
  const line = runtime.data;
  if (!own.length || !line?.enabled) return null;
  if (!line.available && !line.seat?.enabled) return null;
  if (!line.available)
    return (
      <span className={styles.muted}>
        {UNAVAILABLE_REASON[line.reason ?? ""] ?? "现在不能外呼"}
      </span>
    );
  return (
    <Button
      type="primary"
      icon={<PhoneOutlined />}
      title="按本页顺序逐项确认号码，跳过的待办会保留"
      onClick={() => phone.open({ tasks: own, index: 0, timeZone, returnTo })}
    >
      连续回访 · 本页 {own.length} 项
    </Button>
  );
}

export function useQueueRecord(tenantCode: string, task?: FollowUp) {
  return useQuery({
    queryKey: ["workspace", tenantCode, "call-queue", task?.id, task?.version],
    queryFn: task
      ? () => recordApi.detail(tenantCode, task.objectCode, task.recordId)
      : skipToken,
    gcTime: 0,
    retry: false,
  });
}

type StepProps = { tenantCode: string; queue: CallQueue };

export function QueueTask({
  tenantCode,
  queue,
  record,
}: StepProps & { record: RecordSummary }) {
  const task = queue.tasks[queue.index];
  const phone = useWorkspacePhone();
  const now = useNow();
  return (
    <div className={styles.queueTask}>
      <div className={styles.line}>
        <Link
          href={sourceRecordHref(
            tenantCode,
            task.objectCode,
            task.recordId,
            queue.returnTo,
            task.id,
          )}
          onClick={() => phone?.minimize(true)}
        >
          {record.title} · {task.objectName}
        </Link>
        <DueLabel dueAt={task.dueAt} timeZone={queue.timeZone} now={now} />
      </div>
      <strong>{task.title}</strong>
      {record.latestActivity?.content && (
        <details className={styles.muted}>
          <summary>最近沟通</summary>
          {record.latestActivity.content}
        </details>
      )}
    </div>
  );
}

export function QueueActions({
  tenantCode,
  queue,
  busy,
  canComplete,
  noNumber,
}: StepProps & {
  busy: boolean;
  canComplete: boolean;
  /** Nothing to dial here, so moving on is the main action. */
  noNumber: boolean;
}) {
  const phone = useWorkspacePhone();
  const toast = useToast();
  const client = useQueryClient();
  const task = queue.tasks[queue.index];
  const last = queue.index + 1 === queue.tasks.length;
  function advance() {
    if (last) phone?.close();
    else phone?.open({ ...queue, index: queue.index + 1 });
  }
  const complete = useMutation({
    // The call already wrote the communication activity. Just settle the task.
    mutationFn: () =>
      followUpApi.update(tenantCode, task.id, {
        status: "DONE",
        version: task.version,
      }),
    onSettled: () => {
      void client.invalidateQueries({
        queryKey: followUpQueryKeys.root(tenantCode),
      });
      void client.invalidateQueries({
        queryKey: ["workspace", tenantCode, "records", task.objectCode],
      });
    },
  });

  return (
    <div className={`${styles.queueActions} ${styles.dockFoot}`}>
      {complete.isError && (
        <Alert type="error" title={toApiError(complete.error).message} />
      )}
      {canComplete && phone?.dirty && (
        <p className={styles.callNote}>请先保存纪要，再完成待办</p>
      )}
      <div className={styles.callActions}>
        <Button
          type={noNumber ? "primary" : "default"}
          disabled={busy || complete.isPending}
          onClick={advance}
        >
          {last ? "保留待办并结束" : noNumber ? "跳过，看下一条" : "跳过并保留"}
        </Button>
        {canComplete && (
          <Button
            type="primary"
            loading={complete.isPending}
            disabled={busy || phone?.dirty}
            onClick={() =>
              complete.mutate(undefined, {
                onSuccess: () => {
                  toast.success(
                    last ? "待办已完成，本页回访结束" : "待办已完成",
                  );
                  advance();
                },
              })
            }
          >
            {last ? "完成待办并结束" : "完成待办并继续"}
          </Button>
        )}
      </div>
    </div>
  );
}
