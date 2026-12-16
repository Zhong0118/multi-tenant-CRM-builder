"use client";

import { DownloadOutlined, EyeOutlined } from "@ant-design/icons";
import { Alert, Button, Modal, Pagination, Select, Spin } from "antd";
import { useEffect, useState } from "react";
import { downloadFile, fileAccessLost, fileRequest } from "./files-api";
import type { Sheet } from "./preview-data";
import { PdfViewer } from "./pdf-viewer";
import styles from "./document-preview.module.css";

const formats = /\.(pdf|txt|md|csv|xlsx|docx|pptx)$/i;
export function canPreviewDocument(filename: string) {
  return formats.test(filename);
}

type Workbook = { sheets: Sheet[]; moreSheets?: boolean };
type Content =
  Workbook | { html: string } | { text: string } | { pdf: Uint8Array };
type FileProps = { url: string; filename: string };

async function load(
  url: string,
  filename: string,
  signal: AbortSignal,
): Promise<Content> {
  const format = formats.exec(filename)?.[1].toLowerCase();
  if (!format) throw new Error();
  const response = await fileRequest(url, { signal, cache: "no-store" });
  const maxBytes =
    (format === "pdf" ? 20 : ["txt", "md", "csv"].includes(format) ? 2 : 8) *
    1024 *
    1024;
  if (Number(response.headers.get("content-length")) > maxBytes)
    throw new Error();
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.length || bytes.length > maxBytes) throw new Error();
  signal.throwIfAborted();
  if (format === "pdf") return { pdf: bytes };
  if (format === "txt" || format === "md")
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };

  const worker = new Worker(new URL("./preview.worker.ts", import.meta.url), {
    type: "module",
  });
  let timeout: ReturnType<typeof setTimeout>;
  let cancel: () => void;
  const parsed = await new Promise<Workbook | { bytes: Uint8Array }>(
    (resolve, reject) => {
      cancel = () => reject(new Error());
      timeout = setTimeout(cancel, 12000);
      signal.addEventListener("abort", cancel, { once: true });
      worker.onerror = cancel;
      worker.onmessageerror = cancel;
      worker.onmessage = ({ data }) => (data ? resolve(data) : cancel());
      worker.postMessage({ bytes, format }, [bytes.buffer]);
    },
  ).finally(() => {
    clearTimeout(timeout);
    signal.removeEventListener("abort", cancel);
    worker.terminate();
  });
  if ("sheets" in parsed) return parsed;
  const { renderOffice } = await import("./office-preview");
  signal.throwIfAborted();
  if (format !== "docx" && format !== "pptx") throw new Error();
  return { html: await renderOffice(parsed.bytes, format) };
}

function SheetViewer({ sheets, moreSheets }: Workbook) {
  const [index, setIndex] = useState(0);
  const [page, setPage] = useState(1);
  const sheet = sheets[index];
  const size = 25;
  const offset = (page - 1) * size;
  const columnCount = Math.max(0, ...sheet.rows.map((r) => r.length));
  return (
    <>
      <div className={styles.tools}>
        {sheets.length > 1 && (
          <Select
            aria-label="选择工作表"
            value={index}
            options={sheets.map(({ name }, value) => ({ label: name, value }))}
            onChange={(i) => {
              setIndex(i);
              setPage(1);
            }}
          />
        )}
        <span>
          {moreSheets ? "仅前 10 张表 · " : ""}
          {sheet.clipped ? "仅前 500 行、30 列 · " : ""}仅显示单元格值
        </span>
        <Pagination
          size="small"
          simple
          current={page}
          onChange={setPage}
          total={sheet.rows.length}
          pageSize={size}
          showSizeChanger={false}
          hideOnSinglePage
        />
      </div>
      {columnCount ? (
        <div className={styles.grid} key={index + "-" + page}>
          <table aria-label={sheet.name}>
            <thead>
              <tr>
                <th aria-label="行号" />
                {Array.from({ length: columnCount }, (_, i) => (
                  <th key={i} scope="col">
                    {i >= 26 ? "A" : ""}
                    {String.fromCharCode(65 + (i % 26))}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sheet.rows.slice(offset, offset + size).map((row, i) => (
                <tr key={i}>
                  <th scope="row">{offset + i + 1}</th>
                  {Array.from({ length: columnCount }, (_, j) => (
                    <td key={j}>{row[j]}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className={styles.center}>工作表为空</div>
      )}
    </>
  );
}

export function DocumentPreview({
  url,
  filename,
  onClose,
}: FileProps & { onClose: () => void }) {
  const [result, setResult] = useState<{
    url: string;
    content?: Content;
    denied?: boolean;
  }>();
  const [downloadError, setDownloadError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    load(url, filename, controller.signal)
      .then((content) => {
        if (!controller.signal.aborted) setResult({ url, content });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setResult({ url, denied: fileAccessLost(error) });
      });
    return () => controller.abort();
  }, [url, filename]);
  const current = result?.url === url ? result : undefined;
  const data = current?.content;
  return (
    <Modal
      open
      centered
      width="min(1080px, 96vw)"
      title={<div className={styles.title}>{filename}</div>}
      onCancel={onClose}
      footer={null}
    >
      <div className={styles.container}>
        {!current ? (
          <div className={styles.center}>
            <Spin aria-label="加载预览" />
          </div>
        ) : !data ? (
          <div className={styles.center} role="alert">
            {current.denied
              ? "文件已移除或没有访问权限"
              : "暂时无法预览，文件可能过大、已加密或格式不兼容。可下载原件查看。"}
          </div>
        ) : "pdf" in data ? (
          <PdfViewer bytes={data.pdf} />
        ) : "text" in data ? (
          <pre className={styles.text}>{data.text}</pre>
        ) : "html" in data ? (
          <iframe
            title={filename}
            sandbox=""
            referrerPolicy="no-referrer"
            srcDoc={data.html}
          />
        ) : (
          <SheetViewer {...data} />
        )}
      </div>
      {downloadError && <Alert type="error" title={downloadError} />}
      <div className={styles.footer}>
        <span>仅供预览，排版以原件为准</span>
        {!current?.denied && (
          <Button
            loading={busy}
            icon={<DownloadOutlined aria-hidden />}
            onClick={async () => {
              setBusy(true);
              setDownloadError("");
              try {
                await downloadFile(url, filename);
              } catch (error) {
                if (fileAccessLost(error)) setResult({ url, denied: true });
                else setDownloadError("下载失败，请重试");
              } finally {
                setBusy(false);
              }
            }}
          >
            下载原件
          </Button>
        )}
      </div>
    </Modal>
  );
}

export function PreviewButton({ url, filename }: FileProps) {
  const [open, setOpen] = useState(false);
  return (
    canPreviewDocument(filename) && (
      <>
        <Button
          icon={<EyeOutlined aria-hidden />}
          onClick={() => setOpen(true)}
        >
          预览原件
        </Button>
        {open && (
          <DocumentPreview
            key={url}
            url={url}
            filename={filename}
            onClose={() => setOpen(false)}
          />
        )}
      </>
    )
  );
}
