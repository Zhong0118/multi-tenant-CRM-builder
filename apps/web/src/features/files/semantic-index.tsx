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
  const query = useQuery({
    ...fileQueryOptions,
    queryKey: key,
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
  if (!status || (!canBuild && !status.hasVectors)) return null;
  const { completed, total, busy } = status;
  const waiting = busy || action.pending || query.isFetching;
  const label = completed ? "继续建立" : "建立语义索引";

  function build(modelKey: string) {
    setConfirmKey(undefined);
    if (!canBuild || modelKey !== config.modelKey || waiting) return;
    setDeleting(false);
    void action.run(async (signal) => {
      let done = completed;
      while (done < total && !signal.aborted) {
        const response = await fileRequest(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ modelKey }),
          signal,
        });
        const next = (await response.json()) as SemanticStatus;
        if (signal.aborted) return;
        client.setQueryData(key, next);
        if (
          next.busy ||
          next.completed <= done ||
          next.total !== total ||
          next.config?.modelKey !== modelKey ||
          !next.config.enabled ||
          !next.config.canIndex
        )
          return;
        done = next.completed;
      }
    });
  }

  return (
    <div className={styles.actions}>
      <span role="status">
        {!config?.enabled
          ? "已存语义索引"
          : busy
            ? "语义索引处理中"
            : completed === total && total > 0
              ? "语义索引已就绪"
              : "语义索引"}
        {config && " · " + completed + " / " + total + " 段"}
      </span>
      {action.pending && !deleting ? (
        <Button
          size="small"
          onClick={() => {
            action.stop();
            void query.refetch();
          }}
        >
          停止
        </Button>
      ) : busy || action.error ? (
        <Button
          size="small"
          loading={query.isFetching}
          onClick={() => {
            action.clear();
            void query.refetch();
          }}
        >
          刷新进度
        </Button>
      ) : null}
      {canBuild && completed < total && (
        <Button
          size="small"
          disabled={waiting}
          onClick={() => setConfirmKey(config.modelKey)}
        >
          {label}
        </Button>
      )}
      {status.hasVectors && (
        <Popconfirm
          title={"删除 V" + version.versionNumber + " 的语义索引？"}
          description="保留原件、收录和关键词索引。再次建立将消耗 AI 额度。"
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
          onOk={() => build(config.modelKey)}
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
            段。可停止后续批次，已发出的请求仍可能计费。请先确认有权向该服务提供这些资料。
          </p>
        </Modal>
      )}
    </div>
  );
}
