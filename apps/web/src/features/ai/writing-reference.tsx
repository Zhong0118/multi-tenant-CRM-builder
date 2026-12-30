"use client";

import { useState } from "react";
import { Button } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import type { components } from "@crm/contracts";
import { useQuotaExhausted } from "@/features/ai-governance/access";
import { aiQueryKeys } from "./ai-api";
import { KnowledgeLookup } from "./knowledge-lookup";
import { KnowledgeCitations } from "./knowledge-citations";
import { useAssistantMessages } from "./use-assistant-messages";
import styles from "./knowledge.module.css";

// The reference belongs to the private conversation. Do not pass draft text,
// CRM fields or customer details into lookup, or inject citations into drafts.
export function WritingReference({
  tenantCode,
  memberId,
  conversationId,
  select,
  writingScope,
  disabled,
}: {
  tenantCode: string;
  memberId: string;
  conversationId?: string;
  writingScope: NonNullable<
    React.ComponentProps<typeof KnowledgeLookup>["writingScope"]
  >;
  select: (id: string) => void;
  disabled: boolean;
}) {
  const client = useQueryClient();
  const quota = useQuotaExhausted();
  const [turn, setTurn] = useState<components["schemas"]["KnowledgeTurnDto"]>();
  const active = turn?.conversationId === conversationId ? turn : undefined;
  const { messages, fullHistory } = useAssistantMessages(
    tenantCode,
    active?.conversationId,
  );
  const answer = fullHistory.find(
    (m) => m.turnId === active?.turnId && m.role === "ASSISTANT" && m.knowledge,
  );
  return (
    <div className={styles.reference}>
      <KnowledgeLookup
        key={conversationId}
        tenantCode={tenantCode}
        memberId={memberId}
        conversationId={conversationId}
        draft=""
        writingScope={writingScope}
        disabled={disabled || quota}
        onComplete={(next) => {
          setTurn(next);
          select(next.conversationId);
          void client.invalidateQueries({
            queryKey: aiQueryKeys.conversations(tenantCode),
          });
          void client.invalidateQueries({
            queryKey: aiQueryKeys.messages(tenantCode, next.conversationId),
          });
        }}
      />
      {active && (
        <div className={styles.citations}>
          <div className={styles.row}>
            <span className={styles.meta}>仅供核对，不会自动写入草稿</span>
            <Button type="text" size="small" onClick={() => setTurn(undefined)}>
              收起
            </Button>
          </div>
          {answer?.knowledge ? (
            <>
              <span>{answer.content}</span>
              <KnowledgeCitations
                tenantCode={tenantCode}
                conversationId={active.conversationId}
                result={answer.knowledge}
              />
            </>
          ) : (
            <span role="status">
              {messages.isFetching
                ? "正在核对来源…"
                : "暂时无法读取，请返回助手查看会话"}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
