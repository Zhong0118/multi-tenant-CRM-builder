"use client";
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EllipsisOutlined,
  FileOutlined,
  FolderOpenOutlined,
  HolderOutlined,
  LoadingOutlined,
  PlusOutlined,
  SwapOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import { useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Modal, Popconfirm, Space } from "antd";
import { useEffect, useRef, useState } from "react";
import { OVERLAY_SIZE } from "@/components/feedback/overlay-size";
import { DocumentPreview, canPreviewDocument } from "../files/document-preview";
import { AttachmentSourcePicker } from "./attachment-source-picker";
import { downloadFile, fileRequest } from "@/features/files/files-api";
import {
  type AttachmentItem,
  attachmentUrl,
  fileFormats,
  imageFormats,
  refreshAttachments,
  reorderFieldFiles,
  uploadFieldFiles,
} from "./attachment-field-api";
import {
  AttachmentImagePreview,
  AttachmentThumbnail,
  type ImageBrowse,
} from "./attachment-image-preview";
import styles from "./attachment-field.module.css";

export type { AttachmentItem } from "./attachment-field-api";

interface FieldCellProps {
  tenantCode: string;
  objectCode: string;
  recordId: string;
  recordTitle: string;
  field: { id: string; fieldKey: string; label: string; config?: unknown };
  items: AttachmentItem[];
  canEdit: boolean;
  canManageRecord?: boolean;
  browse?: ImageBrowse;
}

export function AttachmentFieldCell({
  tenantCode,
  objectCode,
  recordId,
  recordTitle,
  field,
  items,
  canEdit,
  canManageRecord = false,
  browse,
}: FieldCellProps) {
  const config = field.config as
    { display?: string; maxFiles?: number } | undefined;
  const pictures = config?.display === "image";
  const limit = config?.maxFiles ?? 10;
  const accept = pictures ? imageFormats : fileFormats;
  const base = attachmentUrl(tenantCode, objectCode, recordId);
  const label = `${recordTitle} · ${field.label}`;
  const client = useQueryClient();
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [manage, setManage] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [activeId, setActiveId] = useState<string>();
  const opener = useRef<HTMLButtonElement | null>(null);
  const previewDocument =
    activeId && items.find((item) => item.id === activeId && !item.isImage);
  const images = items.filter((item) => item.isImage);
  const thumbnails = pictures && images.length === items.length;
  const cell = useRef<HTMLDivElement>(null);
  const [capacity, setCapacity] = useState<number>();
  const count = items.length;
  const needsMenu = canEdit || (!thumbnails && count > 1);

  useEffect(() => {
    if (!cell.current || count < 2) return;
    // Observe the space inside the cell, after table padding and layout changes.
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      if (width <= 0) return;
      const gap = 4;
      const slot = (thumbnails ? 32 : 96) + gap;
      // Read-only images need no trailing control if the entire set fits.
      const fitsAll = !needsMenu && count * slot - gap <= width;
      setCapacity(
        fitsAll ? count : Math.max(1, Math.floor((width - 24) / slot)),
      );
    });
    observer.observe(cell.current);
    return () => observer.disconnect();
  }, [count, needsMenu, thumbnails]);

  const visible = items.slice(0, capacity ?? (thumbnails ? 2 : 1));
  const extra = count - visible.length;
  const dragItem = useRef<string | null>(null);

  function report(error: unknown) {
    setError(error instanceof Error ? error.message : "附件操作失败，请重试");
    setManage(true);
  }

  async function change(run: () => Promise<unknown>) {
    if (!canEdit || busy) return;
    setError("");
    setBusy(true);
    try {
      await run();
    } catch (error) {
      report(error);
    } finally {
      // The server may have accepted a subset of a selection or revoked access.
      await refreshAttachments(client, tenantCode, objectCode, recordId);
      setBusy(false);
    }
  }

  function pick(replaceId?: string) {
    const input = picker.current;
    if (!input) return;
    input.dataset.replace = replaceId ?? "";
    input.multiple = !replaceId && limit - items.length > 1;
    input.click();
  }

  function download(item: AttachmentItem) {
    void downloadFile(`${base}/${item.id}`, item.filename).catch(report);
  }

  function reorder(from: number, to: number) {
    if (from < 0 || to < 0 || to >= items.length || to === from) return;
    void change(() => reorderFieldFiles(base, field.id, items, from, to));
  }

  function closePreview() {
    setActiveId(undefined);
    opener.current?.focus({ preventScroll: true });
  }

  function fileButton(item: AttachmentItem, iconOnly: boolean) {
    const preview = item.isImage || canPreviewDocument(item.filename);
    const title = `${preview ? "预览" : "下载"} ${item.filename}`;
    return (
      <button
        type="button"
        key={item.id}
        className={iconOnly ? styles.thumbnail : styles.filename}
        title={title}
        aria-label={title}
        onClick={(event) => {
          if (!preview) return download(item);
          opener.current = event.currentTarget;
          setActiveId(item.id);
        }}
      >
        {item.isImage ? (
          <AttachmentThumbnail src={`${base}/${item.id}/thumbnail`} />
        ) : (
          <FileOutlined />
        )}
        {!iconOnly && <span>{item.filename}</span>}
      </button>
    );
  }

  return (
    <div ref={cell} className={styles.cell} aria-busy={busy}>
      {canEdit && (
        <input
          hidden
          ref={picker}
          type="file"
          accept={accept}
          aria-label={`选择${field.label}文件`}
          onChange={(event) => {
            const input = event.currentTarget;
            const files = Array.from(input.files ?? []);
            const replace = input.dataset.replace;
            input.value = "";
            if (files.length)
              void change(() =>
                uploadFieldFiles(
                  base,
                  field.id,
                  files,
                  accept,
                  limit - items.length,
                  replace,
                ),
              );
          }}
        />
      )}
      {!!items.length ? (
        <>
          {visible.map((item) => fileButton(item, thumbnails))}
          {!canEdit &&
            count === 1 &&
            !items[0].isImage &&
            canPreviewDocument(items[0].filename) && (
              <button
                type="button"
                className={styles.edit}
                title="下载原件"
                aria-label={`下载原件 ${items[0].filename}`}
                onClick={() => download(items[0])}
              >
                <DownloadOutlined />
              </button>
            )}
          {(extra > 0 || needsMenu) && (
            <button
              type="button"
              className={extra > 0 ? styles.more : styles.edit}
              title={`${label} · ${items.length} 个附件`}
              aria-label={`${canEdit ? "管理" : "查看"}${label}，共 ${items.length} 个附件`}
              onClick={() => {
                setManage(true);
                setError("");
              }}
            >
              {busy ? (
                <LoadingOutlined />
              ) : extra > 0 ? (
                `+${extra}`
              ) : (
                <EllipsisOutlined />
              )}
            </button>
          )}
        </>
      ) : canEdit ? (
        <>
          <button
            type="button"
            className={styles.add}
            title={`上传${field.label}`}
            aria-label={`上传${label}`}
            disabled={busy}
            onClick={() => pick()}
          >
            {busy ? <LoadingOutlined /> : <PlusOutlined />}
          </button>
          <button
            type="button"
            className={styles.edit}
            title="从已有文件选择"
            aria-label={`从已有文件选择 · ${label}`}
            disabled={busy}
            onClick={() => setSelecting(true)}
          >
            <FolderOpenOutlined />
          </button>
        </>
      ) : (
        <span className={styles.empty}>—</span>
      )}
      {manage && (
        <Modal
          open
          title={label}
          width={OVERLAY_SIZE.form}
          footer={null}
          onCancel={() => setManage(false)}
        >
          <div className={styles.summary}>
            <span>
              {items.length} / {limit} {pictures ? "张图片" : "个文件"}
            </span>
            {canEdit && items.length < limit && (
              <Space wrap size={4}>
                <Button
                  size="small"
                  icon={<FolderOpenOutlined />}
                  disabled={busy}
                  onClick={() => setSelecting(true)}
                >
                  选择已有
                </Button>
                <Button
                  size="small"
                  icon={<UploadOutlined />}
                  disabled={busy}
                  onClick={() => pick()}
                >
                  添加{pictures ? "图片" : "文件"}
                </Button>
              </Space>
            )}
          </div>
          {error && <Alert type="error" title={error} role="alert" />}
          <ul className={styles.files}>
            {items.map((item, index) => (
              <li
                key={item.id}
                onDragOver={(event) => {
                  if (dragItem.current) event.preventDefault();
                }}
                onDrop={(event) => {
                  if (!dragItem.current) return;
                  event.preventDefault();
                  reorder(
                    items.findIndex((entry) => entry.id === dragItem.current),
                    index,
                  );
                  dragItem.current = null;
                }}
              >
                <div className={styles.fileInfo}>
                  {canEdit && items.length > 1 && (
                    <span
                      title="拖动排序"
                      draggable={!busy}
                      className={styles.grip}
                      onDragStart={(event) => {
                        dragItem.current = item.id;
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData("text/plain", item.filename);
                      }}
                      onDragEnd={() => {
                        dragItem.current = null;
                      }}
                    >
                      <HolderOutlined />
                    </span>
                  )}
                  {fileButton(item, false)}
                  <span className={styles.size}>
                    {Math.max(1, Math.ceil(item.byteSize / 1024))} KB
                  </span>
                </div>
                <div className={styles.actions}>
                  {canEdit && items.length > 1 && (
                    <>
                      {pictures &&
                        item.isImage &&
                        (index === 0 ? (
                          <span className={styles.primary}>首图</span>
                        ) : (
                          <Button
                            size="small"
                            type="link"
                            disabled={busy}
                            onClick={() => reorder(index, 0)}
                          >
                            设为首图
                          </Button>
                        ))}
                      <Button
                        size="small"
                        type="text"
                        title="上移"
                        aria-label={`上移 ${item.filename}`}
                        disabled={busy || index === 0}
                        icon={<ArrowUpOutlined />}
                        onClick={() => reorder(index, index - 1)}
                      />
                      <Button
                        size="small"
                        type="text"
                        title="下移"
                        aria-label={`下移 ${item.filename}`}
                        disabled={busy || index === items.length - 1}
                        icon={<ArrowDownOutlined />}
                        onClick={() => reorder(index, index + 1)}
                      />
                    </>
                  )}
                  <Button
                    size="small"
                    type="text"
                    title="下载原件"
                    aria-label={`下载原件 ${item.filename}`}
                    icon={<DownloadOutlined />}
                    onClick={() => download(item)}
                  />
                  {canEdit && (
                    <>
                      <Button
                        size="small"
                        type="text"
                        title="替换"
                        aria-label={`替换 ${item.filename}`}
                        disabled={busy}
                        icon={<SwapOutlined />}
                        onClick={() => pick(item.id)}
                      />
                      <Popconfirm
                        title="删除这个附件？"
                        description={`${item.filename} 将从本记录移除。如为副本，文件中心的原件不受影响。`}
                        okText="删除"
                        okButtonProps={{ danger: true }}
                        cancelText="取消"
                        onConfirm={() =>
                          change(() =>
                            fileRequest(`${base}/${item.id}`, {
                              method: "DELETE",
                            }),
                          )
                        }
                      >
                        <Button
                          size="small"
                          type="text"
                          title="删除"
                          danger
                          aria-label={`删除 ${item.filename}`}
                          disabled={busy}
                          icon={<DeleteOutlined />}
                        />
                      </Popconfirm>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {canEdit && (
            <div className={styles.hint}>
              {pictures
                ? "支持 JPG、PNG、WebP 静态图片。"
                : "支持图片、PDF、TXT、MD、CSV、DOCX、PPTX、XLSX。"}
              单个不超过 5 MB，每条记录共用 10 个附件、25 MB 额度。
            </div>
          )}
        </Modal>
      )}
      {selecting && canEdit && items.length < limit && (
        <AttachmentSourcePicker
          tenantCode={tenantCode}
          objectCode={objectCode}
          recordId={recordId}
          fieldId={field.id}
          label={label}
          pictures={pictures}
          canManageRecord={canManageRecord}
          onClose={() => setSelecting(false)}
        />
      )}
      {previewDocument && canPreviewDocument(previewDocument.filename) && (
        <DocumentPreview
          url={`${base}/${previewDocument.id}`}
          filename={previewDocument.filename}
          onClose={closePreview}
        />
      )}
      {activeId && images.some((item) => item.id === activeId) && (
        <AttachmentImagePreview
          initial={{ id: recordId, title: recordTitle, base, images }}
          initialIndex={images.findIndex((item) => item.id === activeId)}
          label={field.label}
          browse={browse}
          onClose={closePreview}
        />
      )}
    </div>
  );
}
