"use client";

import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FileDrawer } from "@/features/files/file-detail";
import { filesUrl } from "@/features/files/files-api";
import { hitLocation } from "@/features/files/file-reader";
import type { AiMessage } from "./ai-types";
import { aiQueryKeys } from "./ai-api";
import styles from "./knowledge.module.css";

export function KnowledgeCitations({
  result,
  tenantCode,
  conversationId,
}: {
  result: NonNullable<AiMessage["knowledge"]>;
  tenantCode: string;
  conversationId: string;
}) {
  if (result.status !== "supported" && result.status !== "conflict")
    return null;
  return (
    <KnowledgeSources
      citations={result.citations}
      tenantCode={tenantCode}
      conversationId={conversationId}
    />
  );
}

type Citation = NonNullable<AiMessage["knowledge"]>["citations"][number];

export function KnowledgeSources({
  citations,
  inlineNumber,
  numbered,
  onLost,
  tenantCode,
  conversationId,
}: {
  citations: (Omit<Citation, "text"> & {
    text?: string;
    latestVersionNumber?: number;
  })[];
  inlineNumber?: number;
  numbered?: boolean;
  onLost?: () => void;
  tenantCode: string;
  conversationId: string;
}) {
  const client = useQueryClient();
  const [reading, setReading] = useState<number>();
  const citation = reading === undefined ? undefined : citations[reading];
  const key = useMemo(
    () => ["ai-source", tenantCode, conversationId],
    [tenantCode, conversationId],
  );
  if (!citations.length) return null;
  async function refresh() {
    setReading(undefined);
    onLost?.();
    await client.resetQueries({
      queryKey: aiQueryKeys.messages(tenantCode, conversationId),
    });
  }

  return (
    <>
      {inlineNumber ? (
        <button
          type="button"
          className={styles.footnote}
          aria-label={`来源 ${inlineNumber}，${citations[0].title}`}
          onClick={() => setReading(0)}
        >
          {inlineNumber}
        </button>
      ) : (
        <div className={styles.citations}>
          {citations.map((item, i) => (
            <blockquote key={i} className={styles.quote}>
              <button
                type="button"
                className={styles.source}
                onClick={() => setReading(i)}
              >
                {numbered && `[${i + 1}] `}
                {item.library === "COMPANY"
                  ? "公司知识库"
                  : "我的知识库"} · {item.title} · V{item.versionNumber} ·{" "}
                {hitLocation(item.filename, item.hit)}
              </button>
              {item.text && <span className={styles.excerpt}>{item.text}</span>}
            </blockquote>
          ))}
        </div>
      )}
      {citation && (
        <FileDrawer
          key={citation.versionId}
          tenantCode={tenantCode}
          id={citation.fileId}
          library={citation.latestVersionNumber ? undefined : citation.library}
          hitVersionId={citation.versionId}
          searchHit={citation.hit}
          base={filesUrl(tenantCode)}
          keyword=""
          readOnly
          admin={false}
          queryKey={key}
          onAccessLost={refresh}
          refresh={refresh}
          close={() => setReading(undefined)}
        />
      )}
    </>
  );
}
