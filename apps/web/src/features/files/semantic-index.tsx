import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Modal, Popconfirm } from "antd";
import { useState } from "react";
import {
  fetchFiles,
  fileAccessLost,
  fileQueryOptions,
  fileRequest,
  type FileVersion,
  type SemanticStatus,
} from "./files-api";
import { useSemanticAction } from "./use-semantic-action";
import styles from "./version-knowledge.module.css";

function indexProgress({
  jobStatus,
  errorCode,
  total,
  completed,
  busy,
}: SemanticStatus) {
  if (completed === total && total > 0) return "已就绪";
  switch (jobStatus) {
    case "RUNNING":
      return "处理中";
    case "QUEUED":
      return errorCode === "RATE_LIMITED" ? "限流，等待重试" : "排队中";
    case "PAUSED":
      return errorCode ? "已暂停，额度或预算不足" : "已暂停";
    case "CANCELLED":
      return "已取消";
    case "FAILED":
      if (errorCode === "ACCESS_DENIED") return "失败，资料或授权已变更";
      if (errorCode === "RATE_LIMITED") return "失败，模型限流";
      return "失败，请检查模型服务后重试";
    default:
      return busy ? "处理中" : "";
  }
}

export function SemanticIndex({
  fileUrl,
  version,
  queryKey,
  onAccessLost,
}: {
  fileUrl: string;
  version: FileVersion;
  queryKey: string[];
  onAccessLost: () => void;
}) {
  const url = fileUrl + "/versions/" + version.id + "/knowledge/semantic";
  const client = useQueryClient();
  const key = [...queryKey, "semantic", version.id];
  const query = useQuery<SemanticStatus>({
    ...fileQueryOptions,
    queryKey: key,
    refetchInterval: ({ state }) =>
      ["QUEUED", "RUNNING"].includes(state.data?.jobStatus ?? "") ||
      state.data?.busy
        ? 2500
        : false,
    queryFn: ({ signal }) =>
      fetchFiles<SemanticStatus>(url, signal).catch((error) => {
        if (!signal.aborted && fileAccessLost(error)) onAccessLost();
        throw error;
      }),
  });
  const action = useSemanticAction(onAccessLost);
  const [confirmKey, setConfirmKey] = useState<string>();
  const [deleting, setDeleting] = useState(false);
  const status = query.data;
  const config = status?.config;
  const canBuild = config?.enabled && config.canIndex;
  if (query.isError) {
    return (
      <Alert
        type="warning"
        title="暂时无法读取语义索引状态"
        action={
          <Button size="small" onClick={() => void query.refetch()}>
            重试
          </Button>
        }
      />
    );
  }
  if (!status || (!canBuild && !status.hasVectors && !status.jobId))
    return null;
  const { completed, total, jobStatus, jobId } = status;
  const running = jobStatus === "RUNNING" || jobStatus === "QUEUED";
  const paused = jobStatus === "PAUSED";
  const waiting = action.pending;
  const label = completed ? "继续建立" : "建立语义索引";
  const progress = indexProgress(status);
  function send(command: "build" | "pause" | "resume" | "cancel") {
    setConfirmKey(undefined);
    if (waiting || (command === "build" && !config)) return;
    setDeleting(false);
    void action.run(async (signal) => {
      await client.cancelQueries({ queryKey: key });
      const response = await fileRequest(url, {
        method: command === "build" ? "POST" : "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          command === "build"
            ? { modelKey: config?.modelKey }
            : { jobId, action: command },
        ),
        signal,
      });
      const next = (await response.json()) as SemanticStatus;
      if (!signal.aborted) client.setQueryData(key, next);
    });
  }

  return (
    <div className={styles.actions}>
      <span role="status">
        {config?.enabled || running || paused
          ? "语义索引" + progress
          : "已存语义索引"}
        {config && " · " + completed + " / " + total + " 段"}
      </span>
      {(running || paused) && (
        <>
          <Button
            size="small"
            disabled={waiting || (paused && !canBuild)}
            onClick={() => send(paused ? "resume" : "pause")}
          >
            {paused ? "继续" : "暂停"}
          </Button>
          <Button
            size="small"
            disabled={waiting}
            onClick={() => send("cancel")}
          >
            取消任务
          </Button>
        </>
      )}
      {canBuild && !running && !paused && completed < total && (
        <Button
          size="small"
          disabled={waiting}
          onClick={() => setConfirmKey(config.modelKey)}
        >
          {label}
        </Button>
      )}
      {(status.hasVectors || running || paused) && (
        <Popconfirm
          title={"删除 V" + version.versionNumber + " 的语义索引？"}
          description="保留原件、收录和关键词索引。此条目不再自动建立语义索引。"
          okText="确认删除"
          onConfirm={() =>
            action.run(async (signal) => {
              setDeleting(true);
              await fileRequest(url, { method: "DELETE", signal });
              if (!signal.aborted) {
                await query.refetch();
                await client.invalidateQueries({
                  queryKey: [...queryKey, "list"],
                });
              }
            })
          }
        >
          <Button
            size="small"
            loading={deleting && action.pending}
            disabled={waiting}
            type="text"
            danger
          >
            删除语义索引
          </Button>
        </Popconfirm>
      )}
      {action.error && <Alert type="warning" title={action.error} />}
      {canBuild && confirmKey === config.modelKey && (
        <Modal
          open
          title={label}
          onCancel={() => setConfirmKey(undefined)}
          onOk={() => send("build")}
          okText="确认发送并建立"
          okButtonProps={{ disabled: waiting }}
        >
          <strong className={styles.filename}>
            V{version.versionNumber} · {version.filename}
          </strong>
          <p className={styles.hint}>
            确认后，将此版本剩余的 {total - completed} 段正文分批发送给{" "}
            {config.provider} · {config.model}，会消耗 AI 额度。
          </p>
          <p>
            每批最多 10
            段。离开页面后后台会继续处理，可暂停或取消。已发出的请求仍可能计费。请先确认有权向该服务提供这些资料。
          </p>
        </Modal>
      )}
    </div>
  );
}
