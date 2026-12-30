"use client";

import { ClockCircleOutlined, CopyOutlined } from "@ant-design/icons";
import { Button } from "antd";
import { useContext, useState } from "react";

import { useToast } from "@/components/feedback/use-toast";

import { elapsedSince, formatDuration, useElapsedNow } from "./ai-elapsed";
import styles from "./ai-assistant.module.css";
import { AiErrorState } from "./ai-error-state";
import { AnswerText } from "./ai-rich-text";
import { sourceHref } from "./ai-copy";
import { SourceCard } from "./source-card";
import { KnowledgeCitations, KnowledgeSources } from "./knowledge-citations";
import { ToolActivity } from "./tool-activity";
import { userErrorMessage } from "./ai-turn-reducer";
import { AssistantCommandContext } from "./assistant-commands";
import { QuestionCard } from "./question-card";
import { AssistantBatchCard } from "./assistant-batch-card";
import { AssistantActionCard } from "./assistant-action-card";
import { AiProposalCard } from "./ai-proposal-card";
import type { AiMessage } from "./ai-types";

export function AssistantMessage({
  tenantCode,
  message,
  onRetry,
  onConfirmProposal,
  onRejectProposal,
  proposalBusy,
  proposalError,
}: {
  tenantCode: string;
  message: AiMessage;
  onRetry?: (turnId: string) => void;
  onConfirmProposal?: (proposalId: string) => void;
  onRejectProposal?: (proposalId: string) => void;
  proposalBusy?: boolean;
  proposalError?: string | null;
}) {
  const toast = useToast();
  const commands = useContext(AssistantCommandContext);
  const [copyFailed, setCopyFailed] = useState(false);
  const active =
    message.status === "STREAMING" || message.status === "GENERATING";
  const now = useElapsedNow(active);
  // Persisted GENERATING rows retain the original creation time on retries.
  // Only the local STREAMING projection has a current attempt start.
  const duration = active
    ? message.status === "STREAMING"
      ? elapsedSince(message.createdAt, now)
      : undefined
    : (message.durationMs ??
      (message.completedAt
        ? elapsedSince(message.createdAt, Date.parse(message.completedAt))
        : undefined));
  const partial =
    message.status === "PARTIAL_COMPLETED" ||
    (message.status === "COMPLETED" &&
      message.toolSummary.some((tool) => tool.status === "FAILED"));
  const retryable =
    !active &&
    !message.knowledge &&
    !message.sourceSummary.some((s) => s.kind === "KNOWLEDGE") &&
    !message.proposal &&
    !message.batch &&
    !message.action &&
    !message.questions?.some((question) => question.state === "OPEN") &&
    !proposalBusy &&
    (message.status === "FAILED" ||
      message.status === "CANCELLED" ||
      partial) &&
    onRetry;
  const failedTools = message.toolSummary.filter(
    (tool) => tool.status === "FAILED",
  );
  const references = message.sourceSummary.filter(
    (s) => s.kind === "KNOWLEDGE",
  );
  const outdated = references.filter((s) => s.latestVersionNumber);
  const citationLinks: Record<string, React.ReactNode> = Object.fromEntries(
    message.sourceSummary.flatMap((source) => {
      if (
        source.kind === "KNOWLEDGE" ||
        source.kind === "AGGREGATE" ||
        !source.briefKey ||
        !source.recordId
      )
        return [];
      const label = {
        record: "【记录】",
        activities: "【活动】",
        followups: "【跟进】",
      }[source.briefKey];
      return [[label, sourceHref(tenantCode, source)]];
    }),
  );
  references.forEach((source, i) => {
    citationLinks[`[${i + 1}]`] = (
      <KnowledgeSources
        inlineNumber={i + 1}
        citations={[source]}
        tenantCode={tenantCode}
        conversationId={message.conversationId}
      />
    );
  });
  const waiting =
    (message.status === "STREAMING" || message.status === "GENERATING") &&
    !message.content &&
    message.toolSummary.length === 0 &&
    !message.proposal &&
    !message.batch &&
    !message.action &&
    !message.questions?.length;
  return (
    <article className={styles.assistantRow}>
      <div className={styles.assistantSurface}>
        <div className={styles.answerMeta}>
          <span>
            {active
              ? "正在回答"
              : message.status === "FAILED"
                ? "回答未完成"
                : message.status === "CANCELLED"
                  ? "已停止"
                  : partial
                    ? "回答含未成功的查询"
                    : "AI 回答"}
          </span>
          {duration !== undefined ? (
            <span className={styles.turnDuration}>
              <ClockCircleOutlined aria-hidden />
              {active ? "已用时" : "本轮用时"} {formatDuration(duration)}
            </span>
          ) : null}
        </div>
        {waiting ? <p className={styles.waiting}>正在整理回答…</p> : null}
        <ToolActivity
          tools={message.toolSummary}
          running={active}
          now={
            active
              ? now
              : message.completedAt
                ? Date.parse(message.completedAt)
                : undefined
          }
        />
        {/* The answer reads first; the cards it introduces ("…等待你确认：")
            follow it. */}
        {message.content ? (
          <div className={styles.answerContent}>
            {message.knowledge ? (
              message.content
            ) : (
              <AnswerText content={message.content} links={citationLinks} />
            )}
          </div>
        ) : null}
        {!!outdated.length && (
          <div className={styles.answerActions}>
            {outdated.map((s, i) => (
              <span key={i}>
                {s.title} · 基于 V{s.versionNumber}，已有新版 V
                {s.latestVersionNumber}
              </span>
            ))}
            <Button
              size="small"
              disabled={!commands?.resend || commands.busy}
              onClick={() => commands?.resend?.(message.turnId)}
            >
              按新版重答
            </Button>
          </div>
        )}
        {message.knowledge && (
          <KnowledgeCitations
            tenantCode={tenantCode}
            conversationId={message.conversationId}
            result={message.knowledge}
          />
        )}
        {message.questions?.map((question) => (
          <QuestionCard
            key={question.questionId}
            question={question}
            busy={!commands || commands.busy}
            onAnswer={(value) => commands?.answer(question, value)}
            onCancel={() => commands?.cancel(question)}
          />
        ))}
        {message.batch && (
          <AssistantBatchCard
            tenantCode={tenantCode}
            turnId={message.turnId}
            batch={message.batch}
          />
        )}
        {message.action && (
          <AssistantActionCard
            tenantCode={tenantCode}
            action={message.action}
          />
        )}
        {message.proposal && !message.batch ? (
          <AiProposalCard
            tenantCode={tenantCode}
            proposal={message.proposal}
            busy={proposalBusy}
            mutationError={proposalError}
            onConfirm={() => onConfirmProposal?.(message.proposal!.proposalId)}
            onReject={() => onRejectProposal?.(message.proposal!.proposalId)}
          />
        ) : null}
        {message.content &&
        !message.knowledge &&
        !active &&
        message.status !== "FAILED" ? (
          <div className={styles.answerActions}>
            <Button
              size="small"
              type="text"
              icon={<CopyOutlined aria-hidden />}
              onClick={() => {
                const failed = () => setCopyFailed(true);
                setCopyFailed(false);
                if (!navigator.clipboard) return failed();
                void navigator.clipboard
                  .writeText(message.content)
                  .then(() => toast.success("回答已复制"), failed);
              }}
            >
              复制回答
            </Button>
            {copyFailed ? (
              <span role="alert" className={styles.copyFailed}>
                无法写入剪贴板，请选中回答文字手动复制
              </span>
            ) : null}
          </div>
        ) : null}
        {partial ? (
          <AiErrorState
            message={
              failedTools.some((tool) => tool.detail || tool.errorCode)
                ? "查询未全部成功，请展开查看原因"
                : "部分查询未成功，可展开查看"
            }
            onRetry={retryable ? () => onRetry(message.turnId) : undefined}
          />
        ) : null}
        {!partial &&
        (message.status === "FAILED" || message.status === "CANCELLED") ? (
          <AiErrorState
            message={
              message.status === "CANCELLED"
                ? "回答已停止"
                : userErrorMessage(message.errorCode)
            }
            onRetry={retryable ? () => onRetry(message.turnId) : undefined}
          />
        ) : null}
        {message.sourceSummary.length > 0 ? (
          <div className={styles.sourceBlock}>
            <div className={styles.sourceLabel}>来源</div>
            <div className={styles.sources}>
              {!!references.length && (
                <KnowledgeSources
                  numbered
                  citations={references}
                  tenantCode={tenantCode}
                  conversationId={message.conversationId}
                />
              )}
              {message.sourceSummary.map((source, index) =>
                source.kind === "KNOWLEDGE" ? null : (
                  <SourceCard
                    key={`${source.kind}-${source.objectCode}-${index}`}
                    conversationId={message.conversationId}
                    tenantCode={tenantCode}
                    source={source}
                  />
                ),
              )}
            </div>
          </div>
        ) : null}
      </div>
    </article>
  );
}
