"use client";
import { Pagination } from "antd";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FileVersion } from "./files-api";
import styles from "./files.module.css";

function literal(keyword: string) {
  return new RegExp(keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
}

// Keep the DOM bounded even when every character in a large file matches.
export function Highlight({
  text,
  keyword,
}: {
  text: string;
  keyword: string;
}) {
  const match = keyword && literal(keyword).exec(text);
  if (!match) return text;
  return (
    <>
      {text.slice(0, match.index)}
      <mark className={styles.match}>{match[0]}</mark>
      {text.slice(match.index + match[0].length)}
    </>
  );
}

export function FileReader({
  version,
  text,
  keyword,
}: {
  version: FileVersion;
  text: string;
  keyword: string;
}) {
  const pages = useMemo(
    () => (/\.pdf$/i.test(version.filename) ? text.split("\f") : [text]),
    [text, version.filename],
  );
  const [page, setPage] = useState(() => {
    if (!keyword) return 1;
    const pattern = literal(keyword);
    return Math.max(1, pages.findIndex((part) => pattern.test(part)) + 1);
  });
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const body = content.current;
    if (!body) return;
    body.scrollTop = 0;
    const hit = body.querySelector("mark");
    (hit ?? body).scrollIntoView?.({ block: "center" });
  }, [page]);

  return (
    <section
      className={styles.reader}
      aria-label={`V${version.versionNumber} 正文`}
    >
      <div className={styles.readerHeader}>
        <strong>V{version.versionNumber} 正文</strong>
        {pages.length > 1 && (
          <Pagination
            simple
            size="small"
            current={page}
            pageSize={1}
            total={pages.length}
            showSizeChanger={false}
            onChange={setPage}
          />
        )}
      </div>
      <div className={styles.content} ref={content} tabIndex={0}>
        {pages[page - 1] ? (
          <Highlight text={pages[page - 1]} keyword={keyword} />
        ) : (
          <span className={styles.meta}>本页没有可读取的文字</span>
        )}
      </div>
    </section>
  );
}
