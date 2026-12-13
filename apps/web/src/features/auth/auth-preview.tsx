import { CalendarOutlined } from "@ant-design/icons";

import ledger from "@/components/brand/ledger.webp";

import styles from "./auth-preview.module.css";

export function AuthPreview() {
  return (
    <>
      <p className={styles.headline}>
        从一张表开始
        <br />
        <strong>搭建你的 CRM</strong>
      </p>
      <div
        className={styles.preview}
        role="img"
        aria-label="工作台示例，今天 16:00 与南湖实验学校确认报价单"
        style={{ "--ledger": `url("${ledger.src}")` } as React.CSSProperties}
      >
        <div className={styles.reminder}>
          <span>
            <CalendarOutlined /> 今日待办 · 示例
          </span>
          <strong>16:00　确认报价单</strong>
          南湖实验学校
        </div>
      </div>
    </>
  );
}
