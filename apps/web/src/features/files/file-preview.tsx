import { ExpandOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { Button, Spin } from "antd";
import { useEffect } from "react";
import { PreviewButton, canPreviewDocument } from "./document-preview";
import { FileReader } from "./file-reader";
import {
  fileTextQuery,
  fileDownloadUrl,
  parseState,
  scopeLabel,
  statusLabel,
  type FileItem,
  type Library,
} from "./files-api";
import styles from "./files.module.css";

export function FilePreview({
  base,
  queryKey,
  item,
  library,
  textEnabled,
  keyword,
  open,
  onDenied,
}: {
  base: string;
  queryKey: string[];
  item: FileItem;
  library?: Library;
  textEnabled: boolean;
  keyword: string;
  open: () => void;
  onDenied: () => void;
}) {
  const readable =
    textEnabled && item.status !== "WITHDRAWN" && item.parseStatus === "READY";
  const text = useQuery(
    fileTextQuery(
      queryKey,
      base,
      item.id,
      readable ? item.versionId : undefined,
      library,
    ),
  );
  useEffect(() => {
    if (text.data === null) onDenied();
  }, [text.data, onDenied]);

  if (text.data === null) return null;
  return (
    <aside aria-label="文件预览" className={styles.preview}>
      <div className={styles.previewTop}>
        <h2>{item.title}</h2>
        <Button icon={<ExpandOutlined aria-hidden />} onClick={open}>
          {library ? "打开资料" : "详情与版本"}
        </Button>
      </div>
      <div className={styles.previewMeta}>
        {[
          scopeLabel[item.scope],
          item.objectName,
          item.recordTitle,
          item.knowledge?.category,
          statusLabel[item.status],
          item.byteSize < 1024
            ? `${item.byteSize} B`
            : `${(item.byteSize / 1024).toFixed(1)} KB`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </div>
      {item.status !== "WITHDRAWN" && (
        <PreviewButton
          key={item.versionId}
          url={fileDownloadUrl(base, item.id, item.versionId, library)}
          filename={item.filename}
        />
      )}
      {!readable ? (
        <p className={styles.unavailable}>
          {textEnabled && item.status !== "WITHDRAWN"
            ? parseState(item) + "。"
            : ""}
          {item.status !== "WITHDRAWN" && canPreviewDocument(item.filename)
            ? item.parseQueued
              ? "可先查看原件，完成后即可搜索正文。"
              : "可查看原件，暂不支持搜索文件正文。"
            : "暂无正文预览，可下载原件查看。"}
        </p>
      ) : text.isError ? (
        <p role="alert" className={styles.unavailable}>
          正文加载失败 <Button onClick={() => void text.refetch()}>重试</Button>
        </p>
      ) : text.isFetching || !text.data ? (
        <Spin />
      ) : (
        <FileReader
          version={item}
          text={text.data.text}
          keyword={keyword}
          hit={item.searchHit}
        />
      )}
    </aside>
  );
}
