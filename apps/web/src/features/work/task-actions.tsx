"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Input, Popconfirm } from "antd";
import { useState } from "react";

import { useToast } from "@/components/feedback/use-toast";
import { toApiError } from "@/lib/api/api-error";
import { workKeys, type WorkApi, type WorkTask } from "./work-api";
import { goalKeys } from "./work-goals-api";
import styles from "./work.module.css";

export function TaskActions({
  task,
  tenantCode,
  api,
  preview = false,
}: {
  task: WorkTask;
  tenantCode: string;
  api: WorkApi;
  preview?: boolean;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  // The home list refreshes while the result is being written.
  const [editingVersion, setEditingVersion] = useState<number>();
  const [result, setResult] = useState(task.result);
  const update = useMutation({
    mutationFn: (body: Parameters<WorkApi["updateTask"]>[2]) =>
      api.updateTask(tenantCode, task.id, body),
    onError: async (error) => {
      if (toApiError(error).status === 409) {
        await queryClient.invalidateQueries({
          queryKey: workKeys.allTasks(tenantCode),
        });
      }
    },
    onSuccess: async (_saved, body) => {
      setEditingVersion(undefined);
      toast.success(
        body.status === "DONE"
          ? `已完成「${task.title}」`
          : body.status === "CANCELLED"
            ? `已取消「${task.title}」`
            : `已重新打开「${task.title}」`,
      );
      // The day's report lists the system's task record beside the text.
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: workKeys.allTasks(tenantCode),
        }),
        queryClient.invalidateQueries({
          queryKey: ["workspace", tenantCode, "daily-report"],
        }),
        queryClient.invalidateQueries({
          queryKey: goalKeys.progress(tenantCode),
        }),
      ]);
    },
  });
  const canComplete = task.status === "OPEN" && task.canComplete;
  const stale = editingVersion !== undefined && editingVersion !== task.version;
  if (preview && !canComplete) return null;
  return (
    <>
      {canComplete && editingVersion !== undefined ? (
        <div className={styles.completeForm}>
          {preview && task.notes ? (
            <p className={styles.taskNotes}>{task.notes}</p>
          ) : null}
          <Input.TextArea
            disabled={update.isPending}
            aria-label={`${task.title} 的结果`}
            placeholder="写下结果，例如完成了什么、数字或链接"
            rows={2}
            maxLength={4000}
            value={result}
            onChange={(event) => setResult(event.target.value)}
            autoFocus
          />
          {stale ? (
            <Alert
              type="warning"
              title="任务已更新，请核对最新内容后再提交。"
              action={
                <Button
                  size="small"
                  disabled={update.isPending}
                  onClick={() => {
                    update.reset();
                    setEditingVersion(task.version);
                  }}
                >
                  已核对
                </Button>
              }
            />
          ) : null}
          <div className={styles.formActions}>
            <Button
              size="small"
              disabled={update.isPending}
              onClick={() => {
                update.reset();
                setEditingVersion(undefined);
              }}
            >
              取消
            </Button>
            <Button
              size="small"
              type="primary"
              disabled={stale}
              loading={update.isPending}
              onClick={() =>
                update.mutate({
                  version: editingVersion,
                  status: "DONE",
                  result: result.trim(),
                })
              }
            >
              标记完成
            </Button>
          </div>
        </div>
      ) : (
        <div className={styles.taskActions} data-preview={preview || undefined}>
          {canComplete ? (
            <Button
              size="small"
              disabled={update.isPending}
              aria-label={preview ? `完成任务「${task.title}」` : undefined}
              onClick={() => setEditingVersion(task.version)}
            >
              完成
            </Button>
          ) : null}
          {task.status !== "OPEN" && task.canComplete ? (
            <Button
              size="small"
              type="text"
              loading={update.isPending}
              onClick={() =>
                update.mutate({ version: task.version, status: "OPEN" })
              }
            >
              重新打开
            </Button>
          ) : null}
          {!preview && task.status === "OPEN" && task.canManage ? (
            <Popconfirm
              title={`取消「${task.title}」？`}
              description="取消后仍可在「已取消」中找到并重新打开。"
              okText="取消任务"
              cancelText="保留"
              okButtonProps={{ danger: true }}
              onConfirm={() =>
                update.mutate({ version: task.version, status: "CANCELLED" })
              }
            >
              <Button
                size="small"
                type="text"
                danger
                loading={update.isPending}
              >
                取消任务
              </Button>
            </Popconfirm>
          ) : null}
        </div>
      )}
      {update.isError && !stale ? (
        <Alert
          className={styles.taskError}
          type="error"
          showIcon
          title={`${toApiError(update.error).message}（请求编号：${toApiError(update.error).requestId}）`}
        />
      ) : null}
    </>
  );
}
