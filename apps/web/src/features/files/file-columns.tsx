import {
  DownloadOutlined,
  FileExcelOutlined,
  FileImageOutlined,
  FileMarkdownOutlined,
  FilePdfOutlined,
  FilePptOutlined,
  FileTextOutlined,
  FileWordOutlined,
} from "@ant-design/icons";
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

const date = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function FileIcon({ filename }: { filename: string }) {
  const name = filename.toLowerCase();
  const Icon = name.endsWith(".pdf")
    ? FilePdfOutlined
    : /\.(xlsx|csv)$/.test(name)
      ? FileExcelOutlined
      : /\.(png|jpe?g|webp)$/.test(name)
        ? FileImageOutlined
        : name.endsWith(".md")
          ? FileMarkdownOutlined
          : name.endsWith(".docx")
            ? FileWordOutlined
            : name.endsWith(".pptx")
              ? FilePptOutlined
              : FileTextOutlined;
  return <Icon aria-hidden className={styles.fileIcon} />;
}

export function fileColumns(
  library: Library | undefined,
  keyword: string,
  open: (item: FileItem) => void,
  download: (item: FileItem) => void,
  previewId?: string,
): TableProps<FileItem>["columns"] {
  return [
    {
      title: "文件",
      key: "title",
      render: (_, item) => (
        <div className={styles.fileCell}>
          <FileIcon filename={item.filename} />
          <div>
            <Button
              type="text"
              aria-pressed={previewId ? item.id === previewId : undefined}
              className={styles.title}
              onClick={() => open(item)}
            >
              {item.title}
            </Button>
            {/* One line under the title: how it matched, the file's name, and
                what the hidden columns would say. */}
            <div className={styles.meta}>
              {[
                item.matchSource && matchLabel[item.matchSource],
                item.filename !== item.title && item.filename,
              ]
                .filter(Boolean)
                .map((label) => (
                  <span key={String(label)} className={styles.metaPart}>
                    {label}
                  </span>
                ))}
              <span className={previewId ? styles.metaPart : styles.mobileMeta}>
                {[
                  library === "COMPANY" ? null : scopeLabel[item.scope],
                  item.objectName,
                  item.recordTitle,
                ]
                  .filter(Boolean)
                  .map((label) => label + " · ")}
                {library
                  ? item.knowledge?.category
                  : item.knowledge?.category
                    ? "已收录 · " + item.knowledge.category
                    : parseLabel[item.parseStatus]}{" "}
                · V{item.versionNumber}
                {item.status !== "PUBLISHED" &&
                  " · " + statusLabel[item.status]}
              </span>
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
          </div>
        </div>
      ),
    },
    {
      title: "归属",
      key: "scope",
      hidden: !!previewId,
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
      hidden: !!previewId,
      width: 128,
      responsive: ["md"],
      render: (_, item) =>
        `V${item.versionNumber} · ${statusLabel[item.status]}`,
    },
    {
      title: library ? "分类" : "解析状态",
      key: "parseStatus",
      hidden: !!previewId,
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
      width: 162,
      render: (_, item) => (
        <time className={styles.time} dateTime={item.updatedAt}>
          {date.format(new Date(item.updatedAt))}
        </time>
      ),
    },
    {
      title: "原件",
      key: "download",
      width: 64,
      align: "center",
      render: (_, item) => (
        <Button
          aria-label="下载"
          title={`下载 ${item.filename}`}
          type="text"
          icon={<DownloadOutlined aria-hidden />}
          onClick={() => download(item)}
        />
      ),
    },
  ];
}
