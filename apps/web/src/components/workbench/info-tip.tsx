"use client";

import { InfoCircleOutlined } from "@ant-design/icons";
import { Tooltip } from "antd";
import type { ReactNode } from "react";

import styles from "./info-tip.module.css";

/**
 * A rule or a definition kept beside a title instead of under it. Opens on
 * hover, keyboard focus and tap, so touch screens can read it too. A "click"
 * trigger as well would close it again within the same tap.
 */
export function InfoTip({
  label,
  children,
}: {
  /** Names the button, such as "我的任务说明". */
  label: string;
  children: ReactNode;
}) {
  return (
    <Tooltip title={children} trigger={["hover", "focus"]}>
      <button type="button" className={styles.tip} aria-label={label}>
        <InfoCircleOutlined aria-hidden />
      </button>
    </Tooltip>
  );
}
