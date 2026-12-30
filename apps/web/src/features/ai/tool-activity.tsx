"use client";

import { CheckCircleOutlined, CloseCircleOutlined, LoadingOutlined, RightOutlined, StopOutlined } from "@ant-design/icons";
import { useId, useState } from "react";

import styles from "./ai-assistant.module.css";
import { elapsedSince, formatDuration } from "./ai-elapsed";
import type { AiToolSummary } from "./ai-types";

export function ToolActivity({ tools, running = true, now }: { tools: AiToolSummary[]; running?: boolean; now?: number }) {
  const active = running && tools.some((tool) => tool.status === "RUNNING");
  const reading = active && tools.some((tool) => tool.toolName === "search_knowledge" && tool.status === "RUNNING");
  const knowledge = tools.length === 1 && tools[0].toolName === "search_knowledge" ? tools[0].detail : undefined;
  const completedCount = tools.filter((tool) => tool.status === "COMPLETED").length;
  const failedCount = tools.filter((tool) => tool.status === "FAILED").length;
  const interruptedCount = running ? 0 : tools.filter((tool) => tool.status === "RUNNING").length;
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const open = manualOpen ?? active;
  const id = useId();
  if (tools.length === 0) return null;
  const summary = [`查了 ${tools.length} 次`, failedCount ? `${failedCount} 次失败` : "", interruptedCount ? `${interruptedCount} 次中断` : ""].filter(Boolean).join(" · ");
  return (
    <div className={styles.tools}>
      <button type="button" className={styles.toolToggle} aria-expanded={open} aria-controls={id} onClick={() => setManualOpen(!open)}>
        <span aria-hidden className={failedCount ? styles.toolFailed : styles.toolStatus}>
          {active ? <LoadingOutlined spin /> : failedCount ? <CloseCircleOutlined /> : interruptedCount ? <StopOutlined /> : <CheckCircleOutlined />}
        </span>
        <span>{reading ? "正在查阅知识库…" : active ? "正在查询 CRM 数据…" : failedCount || interruptedCount ? summary : knowledge ?? `查了 ${completedCount} 次 CRM 数据`}</span>
        <RightOutlined aria-hidden className={`${styles.toolChevron} ${open ? styles.toolChevronOpen : ""}`} />
      </button>
      <div id={id} className={`${styles.toolReveal} ${open ? styles.toolRevealOpen : ""}`} inert={!open} aria-hidden={!open}>
        <div>
          <ul className={styles.toolList}>
            {tools.map((tool) => {
              const pending = tool.status === "RUNNING";
              const status = pending ? running ? "进行中" : "已中断" : tool.status === "FAILED" ? "失败" : "成功";
              const duration = tool.durationMs ?? (pending && now !== undefined ? elapsedSince(tool.startedAt, now) : undefined);
              return (
                <li key={tool.callId} className={styles.toolItem}>
                  <span aria-hidden className={tool.status === "FAILED" ? styles.toolFailed : styles.toolStatus}>{pending ? running ? <LoadingOutlined spin /> : <StopOutlined /> : tool.status === "FAILED" ? <CloseCircleOutlined /> : <CheckCircleOutlined />}</span>
                  <div className={styles.toolBody}>
                    <div className={styles.toolName}>{tool.displayName}<span className={styles.toolOutcome}>{status}</span>{duration !== undefined ? <span className={styles.toolDuration}>{formatDuration(duration)}</span> : null}</div>
                    {tool.detail ? <div className={styles.toolDetail}>{tool.detail}</div> : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}
