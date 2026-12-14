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
  const client = useQueryClient();
  const [reading, setReading] = useState<number>();
  const citation =
    reading === undefined ? undefined : result.citations[reading];
  const key = useMemo(
    () => ["ai-source", tenantCode, conversationId],
    [tenantCode, conversationId],
  );
  if (
    !result.citations.length ||
    (result.status !== "supported" && result.status !== "conflict")
  )
    return null;
  async function refresh() {
    setReading(undefined);
    await client.resetQueries({
      queryKey: aiQueryKeys.messages(tenantCode, conversationId),
    });
  }

  return (
    <div className={styles.citations}>
      {result.citations.map((item, i) => (
        <blockquote key={i} className={styles.quote}>
          <button
            type="button"
            className={styles.source}
            onClick={() => setReading(i)}
          >
            {item.library === "COMPANY" ? "公司知识库" : "我的知识库"} ·{" "}
            {item.title} · V{item.versionNumber} ·{" "}
            {hitLocation(item.filename, item.hit)}
          </button>
          <span className={styles.excerpt}>{item.text}</span>
        </blockquote>
      ))}
      {citation && (
        <FileDrawer
          key={citation.versionId}
          tenantCode={tenantCode}
          id={citation.fileId}
          library={citation.library}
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
    </div>
  );
}
