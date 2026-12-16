"use client";
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DownloadOutlined,
  FileImageOutlined,
  RotateRightOutlined,
  ZoomInOutlined,
  ZoomOutOutlined,
} from "@ant-design/icons";
import { Image, Spin } from "antd";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { downloadFile, fileRequest } from "@/features/files/files-api";
import type { AttachmentItem } from "./attachment-field-api";
import styles from "./attachment-field.module.css";

export function AttachmentThumbnail({ src }: { src: string }) {
  const [failed, setFailed] = useState<string>();
  // Authenticated fetch. Next's image optimizer cannot forward the user's cookies.
  return failed === src ? (
    <FileImageOutlined title="缩略图加载失败" />
  ) : (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      crossOrigin="use-credentials"
      loading="lazy"
      alt=""
      onError={() => setFailed(src)}
    />
  );
}

export interface ImageRow {
  id: string;
  title: string;
  base: string;
  images: AttachmentItem[];
}
export interface ImageBrowse {
  page: number;
  lastPage: number;
  rows: () => ImageRow[];
  load: (page: number, signal: AbortSignal) => Promise<ImageRow[]>;
}

type Direction = -1 | 1;

function useImageUrl(url: string, filename: string) {
  const [response, setResponse] = useState<{
    url: string;
    src?: string;
    error?: string;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    let src: string | undefined;
    const type = /\.png$/i.test(filename)
      ? "image/png"
      : /\.webp$/i.test(filename)
        ? "image/webp"
        : "image/jpeg";
    fileRequest(url, { signal: controller.signal, cache: "no-store" })
      .then((r) => r.blob())
      .then((blob) => {
        if (controller.signal.aborted) return;
        src = URL.createObjectURL(blob.slice(0, blob.size, type));
        setResponse({ url, src });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setResponse({
            url,
            error: error instanceof Error ? error.message : "图片加载失败",
          });
      });
    return () => {
      controller.abort();
      if (src) URL.revokeObjectURL(src);
    };
  }, [url, filename]);
  return response?.url === url ? response : undefined;
}

export function AttachmentImagePreview({
  initial,
  initialIndex,
  label,
  browse,
  onClose,
}: {
  initial: ImageRow;
  initialIndex: number;
  label: string;
  browse?: ImageBrowse;
  onClose: () => void;
}) {
  const [page, setPage] = useState<{ number: number; rows: ImageRow[] }>();
  const [rowId, setRowId] = useState(initial.id);
  const [index, setIndex] = useState(initialIndex);
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const [skipped, setSkipped] = useState<{
    direction: Direction;
    page: number;
  }>();
  const rows = page?.rows ?? browse?.rows() ?? [initial];
  const position = rows.findIndex((row) => row.id === rowId);
  const row = rows[position];
  const pageNumber = page?.number ?? browse?.page ?? 1;
  useEffect(() => () => pending.current?.abort(), []);

  function canMove(direction: Direction) {
    if (!browse || loading) return false;
    if (rows[position + direction]) return true;
    const last = skipped?.direction === direction ? skipped.page : pageNumber;
    return direction > 0 ? last < browse.lastPage : last > 1;
  }

  async function move(direction: Direction) {
    if (!browse || !canMove(direction) || pending.current) return;
    setNotice("");
    let nextRow = rows[position + direction];
    const start = skipped?.direction === direction ? skipped.page : pageNumber;
    const controller = new AbortController();
    pending.current = controller;
    try {
      if (!nextRow) {
        setLoading(true);
        // Keep sparse columns from triggering an unbounded scan in one keystroke.
        for (let i = 1; i <= 3; i++) {
          const next = start + i * direction;
          const fetched =
            next === browse.page
              ? browse.rows()
              : await browse.load(next, controller.signal);
          if (controller.signal.aborted) return;
          if (fetched.length) {
            nextRow = fetched[direction > 0 ? 0 : fetched.length - 1];
            setPage(
              next === browse.page
                ? undefined
                : { number: next, rows: fetched },
            );
            break;
          }
          const atEnd = direction > 0 ? next === browse.lastPage : next === 1;
          if (i === 3 || atEnd) {
            setSkipped({ direction, page: next });
            setNotice(
              atEnd ? "此方向没有更多图片" : "连续三页未找到图片，可继续翻阅",
            );
            return;
          }
        }
      }
      setRowId(nextRow.id);
      setSkipped(undefined);
      setIndex(0);
    } catch {
      if (!controller.signal.aborted) setNotice("记录加载失败，请重试");
    } finally {
      pending.current = null;
      setLoading(false);
    }
  }

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!row?.images[index]) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      void move(event.key === "ArrowDown" ? 1 : -1);
    }
  });
  useEffect(() => {
    const handle = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, []);

  const item = row?.images[index];
  if (!item) return null;
  return (
    <ImageViewer
      key={row.id}
      row={row}
      index={index}
      label={label}
      onClose={onClose}
      onSelect={setIndex}
      onError={setNotice}
      status={loading ? "查找下一张图片…" : notice}
      navigation={
        browse && (
          <>
            <button
              type="button"
              title="上一条记录 (↑)"
              aria-label="上一条记录"
              disabled={!canMove(-1)}
              onClick={() => void move(-1)}
            >
              <ArrowUpOutlined />
            </button>
            <button
              type="button"
              title="下一条记录 (↓)"
              aria-label="下一条记录"
              disabled={!canMove(1)}
              onClick={() => void move(1)}
            >
              <ArrowDownOutlined />
            </button>
          </>
        )
      }
    />
  );
}

function ImageViewer({
  row,
  index,
  label,
  onClose,
  onSelect,
  navigation,
  status,
  onError,
}: {
  row: ImageRow;
  index: number;
  label: string;
  onClose: () => void;
  onSelect: (index: number) => void;
  navigation: React.ReactNode;
  status: string;
  onError: (error: string) => void;
}) {
  const item = row.images[index];
  const url = `${row.base}/${item.id}`;
  const image = useImageUrl(url, item.filename);
  const title = `${row.title} · ${label}`;
  return (
    <Image.PreviewGroup
      items={row.images.map((imageItem, i) => ({
        src: i === index ? image?.src : undefined,
        alt: imageItem.filename,
      }))}
      classNames={{ popup: { root: styles.preview } }}
      preview={{
        alt: title,
        open: true,
        current: index,
        onOpenChange: (visible) => {
          if (!visible) onClose();
        },
        onChange: onSelect,
        imageRender: (node) => (
          <>
            <div className={styles.previewHeader}>
              <b>{title}</b>
              <span>{item.filename}</span>
            </div>
            {image?.src ? (
              node
            ) : image?.error ? (
              <span role="alert">{image.error}</span>
            ) : (
              <Spin aria-label="加载原图" />
            )}
          </>
        ),
        countRender: (current, count) => (
          <span aria-live="polite">{status || `${current} / ${count}`}</span>
        ),
        actionsRender: (_, { actions, transform }) => (
          <>
            <div className={styles.toolbar}>
              {navigation}
              <button
                type="button"
                title="缩小"
                aria-label="缩小"
                disabled={!image?.src || transform.scale <= 1}
                onClick={actions.onZoomOut}
              >
                <ZoomOutOutlined />
              </button>
              <button
                type="button"
                title="放大"
                aria-label="放大"
                disabled={!image?.src || transform.scale >= 50}
                onClick={actions.onZoomIn}
              >
                <ZoomInOutlined />
              </button>
              <button
                type="button"
                title="旋转"
                aria-label="旋转"
                disabled={!image?.src}
                onClick={actions.onRotateRight}
              >
                <RotateRightOutlined />
              </button>
              <button
                type="button"
                title="下载原图"
                aria-label="下载原图"
                onClick={() =>
                  void downloadFile(url, item.filename).catch(() =>
                    onError("下载失败，请重试"),
                  )
                }
              >
                <DownloadOutlined />
              </button>
            </div>
            {row.images.length > 1 && (
              <div className={styles.strip}>
                {row.images.map((entry, i) => (
                  <button
                    type="button"
                    key={entry.id}
                    className={styles.thumbnail}
                    aria-current={i === index}
                    aria-label={entry.filename}
                    onClick={() => actions.onActive(i - index)}
                  >
                    <AttachmentThumbnail
                      src={`${row.base}/${entry.id}/thumbnail`}
                    />
                  </button>
                ))}
              </div>
            )}
          </>
        ),
      }}
    />
  );
}
