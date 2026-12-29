// Server components render this panel too, and the icons need React context.
"use client";

import { CloseCircleOutlined, InfoCircleOutlined } from "@ant-design/icons";
import type { ReactNode } from "react";

import { ReadingPanel } from "./surface";
import styles from "./state-panel.module.css";

export function StatePanel({
  title,
  description,
  action,
  tone = "empty",
}: {
  title: string;
  description: string;
  action?: ReactNode;
  tone?: "empty" | "error" | "blocked";
}) {
  return (
    <ReadingPanel className={styles.panel} ariaLabel={title}>
      <div className={styles.content} data-tone={tone}>
        {tone === "empty" ? null : (
          <span className={styles.icon} aria-hidden>
            {tone === "error" ? <CloseCircleOutlined /> : <InfoCircleOutlined />}
          </span>
        )}
        <div>
          <h2>{title}</h2>
          <p>{description}</p>
          {action ? <div className={styles.action}>{action}</div> : null}
        </div>
      </div>
    </ReadingPanel>
  );
}
