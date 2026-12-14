import { Button, Tag, type TableProps } from "antd";
import { Highlight, hitLocation } from "./file-reader";
import {
  parseLabel,
  scopeLabel,
  statusLabel,
  type FileItem,
  type Library,
} from "./files-api";
import styles from "./files.module.css";

const matchLabel = {
  keyword: "关键词匹配",
  semantic: "语义相近",
  both: "关键词 + 语义",
} satisfies Record<NonNullable<FileItem["matchSource"]>, string>;

export function fileColumns(
  library: Library | undefined,
  keyword: string,
  open: (item: FileItem) => void,
  download: (item: FileItem) => void,
): TableProps<FileItem>["columns"] {
  return [
    {
      title: "文件",
      key: "title",
      render: (_, item) => (
        <>
          <Button
            type="link"
            className={styles.title}
            onClick={() => open(item)}
          >
            {item.title}
          </Button>
          {(item.filename !== item.title || item.matchSource) && (
            <div className={styles.meta}>
              {item.matchSource && <span>{matchLabel[item.matchSource]}</span>}
              {item.matchSource && item.filename !== item.title && " · "}
              {item.filename !== item.title && item.filename}
            </div>
          )}
          <div className={styles.mobileMeta}>
            {[scopeLabel[item.scope], item.objectName, item.recordTitle]
              .filter(Boolean)
              .join(" / ")}{" "}
            · V{item.versionNumber} ·{" "}
            {library ? item.knowledge?.category : statusLabel[item.status]}
          </div>
          {library && item.knowledge?.indexed === false && (
            <div className={styles.meta}>正文仅支持原文匹配</div>
          )}
          {item.excerpt && item.status !== "WITHDRAWN" && (
            <button
              type="button"
              className={styles.excerpt}
              onClick={() => open(item)}
            >
              {item.searchHit && (
                <span className={styles.location}>
                  {hitLocation(item.filename, item.searchHit)}
                </span>
              )}
              <Highlight
                text={item.excerpt}
                keyword={keyword}
                terms={item.searchHit?.terms}
              />
            </button>
          )}
        </>
      ),
    },
    {
      title: "归属",
      key: "scope",
      width: "18%",
      responsive: ["md"],
      render: (_, item) => (
        <>
          {scopeLabel[item.scope]}
          {item.objectName && (
            <div className={styles.meta}>
              {[item.objectName, item.recordTitle].filter(Boolean).join(" / ")}
            </div>
          )}
        </>
      ),
    },
    {
      title: "版本",
      key: "version",
      width: 128,
      responsive: ["md"],
      render: (_, item) =>
        `V${item.versionNumber} · ${statusLabel[item.status]}`,
    },
    {
      title: library ? "分类" : "解析状态",
      key: "parseStatus",
      width: "16%",
      responsive: ["md"],
      render: (_, item) =>
        library ? (
          <span className={styles.categoryText}>
            {item.knowledge?.category}
          </span>
        ) : (
          <>
            <Tag>{parseLabel[item.parseStatus]}</Tag>
            {item.knowledge?.category && (
              <div className={styles.meta}>
                已收录 · {item.knowledge.category}
              </div>
            )}
          </>
        ),
    },
    {
      title: "更新时间",
      key: "updatedAt",
      responsive: ["lg"],
      width: 185,
      render: (_, item) => new Date(item.updatedAt).toLocaleString(),
    },
    {
      title: "原件",
      key: "download",
      width: 80,
      render: (_, item) => (
        <Button type="link" onClick={() => download(item)}>
          下载
        </Button>
      ),
    },
  ];
}
