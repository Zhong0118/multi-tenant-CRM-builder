import { Pagination, Spin } from "antd";
import { useEffect, useRef, useState } from "react";
import type {
  PDFDocumentProxy,
  PDFDocumentLoadingTask,
  RenderTask,
} from "pdfjs-dist";
import styles from "./document-preview.module.css";

export function PdfViewer({ bytes }: { bytes: Uint8Array }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(1);
  const [ready, setReady] = useState(0);
  const [failed, setFailed] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let closed = false;
    let task: PDFDocumentLoadingTask | undefined;
    async function open() {
      const { getDocument, GlobalWorkerOptions } = await import("pdfjs-dist");
      if (closed) return;
      GlobalWorkerOptions.workerSrc = new URL(
        "pdfjs-dist/build/pdf.worker.min.mjs",
        import.meta.url,
      ).toString();
      task = getDocument({
        data: bytes.slice(),
        maxImageSize: 32_000_000,
        useWasm: false,
      });
      const doc = await task.promise;
      if (!closed) setPdf(doc);
    }
    void open().catch(() => {
      if (!closed) setFailed(true);
    });
    return () => {
      closed = true;
      void task?.destroy();
    };
  }, [bytes]);

  useEffect(() => {
    const target = canvas.current;
    if (!pdf || !target) return;
    let closed = false;
    let job: RenderTask | undefined;
    async function paint(doc: PDFDocumentProxy, element: HTMLCanvasElement) {
      const sheet = await doc.getPage(page);
      if (closed) return;
      const size = sheet.getViewport({ scale: 1 });
      const viewport = sheet.getViewport({
        scale: Math.min(2000 / size.width, 3200 / size.height),
      });
      element.width = viewport.width;
      element.height = viewport.height;
      job = sheet.render({ canvas: element, viewport });
      await job.promise;
      if (!closed) setReady(page);
      sheet.cleanup();
    }
    void paint(pdf, target).catch(() => {
      if (!closed) setFailed(true);
    });
    return () => {
      closed = true;
      job?.cancel();
    };
  }, [page, pdf]);

  if (failed)
    return (
      <div className={styles.center} role="alert">
        无法预览这份 PDF，请下载原件查看
      </div>
    );
  return (
    <>
      {pdf && (
        <div className={styles.tools}>
          <span>共 {pdf.numPages} 页</span>
          <Pagination
            simple
            size="small"
            current={page}
            total={pdf.numPages}
            pageSize={1}
            showSizeChanger={false}
            hideOnSinglePage
            onChange={(value) => {
              setReady(0);
              setPage(value);
            }}
          />
        </div>
      )}
      {ready !== page && (
        <div className={styles.center}>
          <Spin aria-label="渲染 PDF" />
        </div>
      )}
      <div className={styles.pdf} key={page} hidden={ready !== page}>
        <canvas ref={canvas} aria-label={"第 " + page + " 页"} />
      </div>
    </>
  );
}
