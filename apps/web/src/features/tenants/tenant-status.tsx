import { StatusTag } from "@/components/workbench/status-tag";

const STATUS_COPY = {
  DRAFT: "草稿",
  ACTIVE: "运行中",
  SUSPENDED: "已暂停",
  CLOSED: "已关闭",
} as const;

const STATUS_TONE = {
  DRAFT: "warning",
  ACTIVE: "success",
  SUSPENDED: "warning",
  CLOSED: "neutral",
} as const;

export type TenantStatus = keyof typeof STATUS_COPY;

export function tenantStatusText(status: TenantStatus) {
  return STATUS_COPY[status];
}

export function TenantStatusTag({ status }: { status: TenantStatus }) {
  return (
    <StatusTag tone={STATUS_TONE[status]}>{STATUS_COPY[status]}</StatusTag>
  );
}
