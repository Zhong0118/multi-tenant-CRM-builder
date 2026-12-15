"use client";

import { FeatureGate, CurrentQuotaNotice, AccessReason } from "@/features/ai-governance/access";
import { Button, Input } from "antd";
import type { TextAreaRef } from "antd/es/input/TextArea";
import type { ReactNode, RefObject } from "react";

import styles from "./ai-assistant.module.css";
import type { AiTurnPhase } from "./ai-types";

export function AiComposer({
  value,
  phase,
  onChange,
  onSend,
  onStop,
  inputRef,
  actions,
  disabled = false,
}: {
  value: string;
  phase: AiTurnPhase;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  disabled?: boolean;
  inputRef?: RefObject<TextAreaRef | null>;
  actions?: ReactNode;
}) {
  const generating = phase === "SENDING" || phase === "STREAMING";
  return (
    <div className={styles.composerDock}>
      <CurrentQuotaNotice />
      <FeatureGate feature="assistant" fallback={<AccessReason />}><div className={styles.composer} aria-busy={generating}>
        {generating ? <span className={styles.composerStatus}>正在生成回答…</span> : null}
        <Input.TextArea
          ref={inputRef}
          disabled={disabled}
          value={value}
          autoSize={{ minRows: 2, maxRows: 6 }}
          placeholder="输入你的问题，修改前会先请你确认"
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && generating) {
              event.preventDefault();
              onStop();
            }
          }}
          onPressEnter={(event) => {
            if (event.shiftKey) return;
            event.preventDefault();
            if (disabled || generating || !value.trim()) return;
            onSend();
          }}
        />
        <div className={styles.composerBar}>
          <div className={styles.composerMeta}>{actions}</div>
          <div className={styles.composerActions}>
            {generating ? (
              <Button aria-label="停止" onClick={onStop}>
                停止
              </Button>
            ) : (
              <Button
                type="primary"
                aria-label="发送"
                disabled={disabled || !value.trim()}
                onClick={onSend}
              >
                发送
              </Button>
            )}
          </div>
        </div>
      </div></FeatureGate>
    </div>
  );
}
