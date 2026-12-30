import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Modal } from "antd";
import { useEffect, useRef, useState } from "react";
import {
  fetchFiles,
  fileQueryOptions,
  fileRequest,
  fileAccessLost,
  type FileVersion,
  type OcrStatus,
} from "./files-api";
import { useSemanticAction } from "./use-semantic-action";
import styles from "./version-knowledge.module.css";

const failures: Record<string, string> = {
  OCR_PAGE_LIMIT: "PDF 超过 10 页，请拆分后上传",
  OCR_TIMEOUT: "PDF 处理超时，请拆分后重试",
  OCR_INVALID_PDF: "无法渲染 PDF，请检查文件或拆分后重试",
  OCR_INVALID_IMAGE: "仅支持不超过 3200 万像素的静态 JPEG、PNG 或 WebP",
  OCR_SIZE: "单页图片超过 1 MiB，请压缩后重试",
  OCR_INVALID_TEXT: "转写不完整，请拆分后重试",
  OCR_EMPTY: "未识别到文字",
  ACCESS_DENIED: "资料或授权已变更",
  RATE_LIMITED: "模型限流，请稍后重试",
};

function progress({ jobStatus, errorCode, completed, total }: OcrStatus) {
  switch (jobStatus) {
    case "QUEUED":
      return errorCode === "RATE_LIMITED"
        ? "限流，等待重试"
        : completed
          ? "识别中"
          : "排队中";
    case "RUNNING":
      return "识别中";
    case "PAUSED":
      return errorCode ? "已暂停，额度或预算不足" : "已暂停";
    case "CANCELLED":
      return "已取消";
    case "FAILED":
      return "已失败，" + (failures[errorCode ?? ""] ?? "请检查原件或模型配置");
    case "SUCCEEDED":
      return "已完成";
    default:
      return total ? "识别中" : "";
  }
}

export function DocumentOcr({
  fileUrl,
  version,
  queryKey,
  refresh,
  onAccessLost,
}: {
  fileUrl: string;
  version: FileVersion;
  queryKey: string[];
  refresh: () => Promise<void>;
  onAccessLost: () => void;
}) {
  const url = fileUrl + "/versions/" + version.id + "/ocr";
  const key = [...queryKey, "ocr", version.id];
  const client = useQueryClient();
  const action = useSemanticAction(onAccessLost);
  const [confirmation, setConfirmation] = useState<string>();
  const query = useQuery({
    ...fileQueryOptions,
    queryKey: key,
    queryFn: ({ signal }) =>
      fetchFiles<OcrStatus>(url, signal).catch((error) => {
        if (!signal.aborted && fileAccessLost(error)) onAccessLost();
        throw error;
      }),
    refetchInterval: ({ state }) =>
      ["QUEUED", "RUNNING"].includes(state.data?.jobStatus ?? "")
        ? 2000
        : false,
  });
  const status = query.data;
  const running =
    status?.jobStatus === "QUEUED" || status?.jobStatus === "RUNNING";
  const paused = status?.jobStatus === "PAUSED";
  const watching = useRef(false);
  useEffect(() => {
    if (watching.current && status?.jobStatus === "SUCCEEDED") void refresh();
    watching.current = running || paused;
  }, [running, paused, status?.jobStatus, refresh]);
  if (!status || query.isError || (!status.config && !status.jobId))
    return null;
  const { config, jobId, total, completed } = status;
  function send(command: "start" | "pause" | "resume" | "cancel") {
    setConfirmation(undefined);
    void action.run(async (signal) => {
      await client.cancelQueries({ queryKey: key });
      const response = await fileRequest(url, {
        method: command === "start" ? "POST" : "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          command === "start"
            ? { modelKey: confirmation }
            : { jobId, action: command },
        ),
        signal,
      });
      const next = (await response.json()) as OcrStatus;
      if (!signal.aborted) client.setQueryData(key, next);
    });
  }
  return (
    <div className={styles.actions}>
      {jobId && (
        <span role="status">
          OCR {progress(status)}
          {total > 0 && ` · ${completed} / ${total} 页`}
        </span>
      )}
      {running || paused ? (
        <>
          <Button
            size="small"
            disabled={action.pending || (paused && !config)}
            onClick={() => send(paused ? "resume" : "pause")}
          >
            {paused ? "继续" : "暂停"}
          </Button>
          <Button
            size="small"
            disabled={action.pending}
            onClick={() => send("cancel")}
          >
            取消任务
          </Button>
        </>
      ) : (
        config && (
          <Button
            size="small"
            disabled={action.pending}
            onClick={() => setConfirmation(config.modelKey)}
          >
            识别文字（OCR）
          </Button>
        )
      )}
      {action.error && <Alert type="warning" title={action.error} />}
      {config && confirmation === config.modelKey && (
        <Modal
          open
          title="识别文字（OCR）"
          okText="确认发送并识别"
          onCancel={() => setConfirmation(undefined)}
          onOk={() => send("start")}
          confirmLoading={action.pending}
        >
          <strong className={styles.filename}>
            V{version.versionNumber} · {version.filename}
          </strong>
          <p className={styles.hint}>
            确认后将逐页发送图片给 {config.provider} · {config.model}，消耗 AI
            额度。请确认有权向该服务提供这些资料。
          </p>
          <p>
            扫描 PDF 最多 10 页，静态图片最多 3200 万像素。发送前长边缩至 1800
            像素以内，单页最多 1 MiB，每页最多输出 4096 token。
          </p>
          <p>
            离开页面后后台继续处理。暂停或取消后，已发出的请求仍可能计费。成功后会更新本版本正文和已有知识库索引，请对照原件核实。
          </p>
        </Modal>
      )}
    </div>
  );
}
