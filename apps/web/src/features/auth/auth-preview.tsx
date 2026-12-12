import { CalendarOutlined } from "@ant-design/icons";

import { StatusTag } from "@/components/workbench/status-tag";

import styles from "./auth-preview.module.css";

/** Static illustration of the same fictional day as the public follow-up demo. */
export function AuthPreview() {
  return (
    <div
      className={styles.preview}
      role="img"
      aria-label="工作台示例，周航有一项逾期跟进，两项今天到期的跟进"
    >
      <div className={styles.heading}>
        <strong>
          <CalendarOutlined /> 我的工作台
        </strong>
        <span>周航 · 示例数据</span>
      </div>
      <ul className={styles.agenda}>
        <li>
          <StatusTag tone="danger">逾期 2 天</StatusTag>
          <strong>补发合同盖章页</strong>
          <span>滨江职业学校</span>
        </li>
        <li>
          <span>今天 16:00</span>
          <strong>确认报价单</strong>
          <span>南湖实验学校</span>
        </li>
        <li>
          <span>今天 17:30</span>
          <strong>回访样品意见</strong>
          <span>城东社区医院</span>
        </li>
      </ul>
      <div className={styles.progress}>
        今日目标 · 完成跟进
        <progress max={5} value={3} />
        <strong>3 / 5</strong>
      </div>
    </div>
  );
}
