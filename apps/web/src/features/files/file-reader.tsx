"use client";
import { Pagination } from "antd";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { FileSearchHit, FileVersion } from "./files-api";
import styles from "./files.module.css";

export function hitLocation(filename: string, hit: FileSearchHit) {
  const location = hit.location;
  return [
    location?.sheet,
    location?.slide && `第 ${location.slide} 张幻灯片`,
    location?.table && `表 ${location.table}`,
    location?.row && `第 ${location.row} 行`,
    /\.pdf$/i.test(filename) && `第 ${hit.page} 页`,
    !location?.row && `第 ${hit.paragraph} 段起`,
    hit.heading,
  ]
    .filter(Boolean)
    .join(" · ");
}

function escapeLiteral(term: string) {
  return term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Limit the number of rendered marks, even for a single repeated character.
export function Highlight({
  text,
  keyword,
  terms,
}: {
  text: string;
  keyword: string;
  terms?: string[];
}) {
  const words = [...new Set([keyword, ...(terms ?? [])].filter(Boolean))];
  if (!words.length) return text;
  const pattern = new RegExp(
    words
      .sort((a, b) => b.length - a.length)
      .map(escapeLiteral)
      .join("|"),
    "giu",
  );
  const parts: ReactNode[] = [];
  const maxMarks = terms?.length ? 16 : 1;
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    parts.push(
      text.slice(cursor, match.index),
      <mark className={styles.match} key={match.index}>
        {match[0]}
      </mark>,
    );
    cursor = match.index + match[0].length;
    if (parts.length === maxMarks * 2) break;
  }
  return (
    <>
      {parts}
      {text.slice(cursor)}
    </>
  );
}

// PostgreSQL offsets count code points in the entire source, including form
// feeds. JS slice uses UTF-16. Walk only to the hit, without a full character array.
function pageRange(text: string, hit: FileSearchHit) {
  let start = 0;
  let end = 0;
  for (let point = 0; point < hit.end && end < text.length; point++) {
    if (point === hit.start) start = end;
    end += text.codePointAt(end)! > 0xffff ? 2 : 1;
  }
  const offset = text.lastIndexOf("\f", start - 1) + 1;
  return { start: start - offset, end: end - offset };
}

export function FileReader({
  version,
  text,
  keyword,
  hit,
}: {
  version: Pick<FileVersion, "versionNumber" | "filename">;
  text: string;
  keyword: string;
  hit?: FileSearchHit | null;
}) {
  const pages = useMemo(
    () => (/\.pdf$/i.test(version.filename) ? text.split("\f") : [text]),
    [text, version.filename],
  );
  const range = useMemo(() => hit && pageRange(text, hit), [text, hit]);
  const [page, setPage] = useState(() => {
    if (hit) return hit.page;
    if (!keyword) return 1;
    const pattern = new RegExp(escapeLiteral(keyword), "iu");
    return Math.max(1, pages.findIndex((part) => pattern.test(part)) + 1);
  });
  const content = useRef<HTMLDivElement>(null);
  const passage = useRef<HTMLSpanElement>(null);
  const current = pages[page - 1];
  useLayoutEffect(() => {
    const body = content.current;
    if (!body) return;
    const target = body.querySelector("mark") ?? passage.current;
    // A preview must never scroll the surrounding file list or its toolbar.
    body.scrollTop = target
      ? body.scrollTop +
        target.getBoundingClientRect().top -
        body.getBoundingClientRect().top -
        body.clientHeight / 3
      : 0;
  }, [page, range]);

  return (
    <section
      className={styles.reader}
      aria-label={`V${version.versionNumber} 正文`}
    >
      <div className={styles.readerHeader}>
        <div>
          <strong>V{version.versionNumber} 正文</strong>
          {hit?.page === page && (
            <span className={styles.location}>
              {hitLocation(version.filename, hit)}
            </span>
          )}
        </div>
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
        {!current ? (
          <span className={styles.meta}>本页没有可读取的文字</span>
        ) : hit?.page === page && range ? (
          <>
            {current.slice(0, range.start)}
            <span className={styles.passage} ref={passage}>
              <Highlight
                text={current.slice(range.start, range.end)}
                keyword={keyword}
                terms={hit.terms}
              />
            </span>
            {current.slice(range.end)}
          </>
        ) : (
          <Highlight text={current} keyword={keyword} />
        )}
      </div>
    </section>
  );
}
