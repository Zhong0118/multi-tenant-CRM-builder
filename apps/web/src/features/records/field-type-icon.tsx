"use client";

import {
  CalendarOutlined,
  CheckSquareOutlined,
  ClockCircleOutlined,
  DollarOutlined,
  FieldNumberOutlined,
  FieldStringOutlined,
  LinkOutlined,
  MailOutlined,
  PaperClipOutlined,
  PhoneOutlined,
  TagsOutlined,
  UserOutlined,
} from "@ant-design/icons";
import styles from "./record-list.module.css";

const icons = {
  TEXT: FieldStringOutlined,
  TEXTAREA: FieldStringOutlined,
  PHONE: PhoneOutlined,
  ATTACHMENT: PaperClipOutlined,
  EMAIL: MailOutlined,
  SINGLE_SELECT: TagsOutlined,
  MULTI_SELECT: TagsOutlined,
  MEMBER: UserOutlined,
  BOOLEAN: CheckSquareOutlined,
  NUMBER: FieldNumberOutlined,
  MONEY: DollarOutlined,
  DATE: CalendarOutlined,
  DATETIME: ClockCircleOutlined,
};

/** What kind of value a field holds, beside its name in 显示设置. */
export function FieldTypeIcon({ type }: { type: string }) {
  const Icon = icons[type as keyof typeof icons] ?? LinkOutlined;
  return <Icon aria-hidden className={styles.fieldTypeIcon} />;
}
