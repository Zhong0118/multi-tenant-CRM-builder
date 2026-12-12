"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Drawer, Skeleton } from "antd";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

import { sourceRecordHref } from "@/features/records/source-navigation";
import { loadMetricRecords } from "./dashboard-api";
import type {
  DashboardRuntime,
  DashboardRuntimeWidget,
} from "./dashboard-types";
import { formatDashboardValue } from "./dashboard-value-format";
import styles from "./dashboard-analysis.module.css";

type MetricDetailsProps = {
  tenantCode: string;
  dashboardCode: string;
  publicationId: string;
  period: DashboardRuntime["period"];
  widget: Extract<DashboardRuntimeWidget, { type: "METRIC"; state: "READY" }>;
};

export function MetricDetails(props: MetricDetailsProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        className={styles.detailsButton}
        type="button"
        aria-label={`查看${props.widget.title}明细`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        查看明细
      </button>
      <Drawer
        title={`${props.widget.title} · 记录明细`}
        open={open}
        onClose={() => setOpen(false)}
        destroyOnHidden
        size={460}
      >
        {open ? <MetricRecords {...props} /> : null}
      </Drawer>
    </>
  );
}

function MetricRecords({
  tenantCode,
  dashboardCode,
  publicationId,
  period: { from, to },
  widget,
}: MetricDetailsProps) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const source = `${pathname}${search ? `?${search}` : ""}`;
  const query = { from, to, widgetId: widget.id, publicationId };
  const records = useQuery({
    queryKey: ["workspace", tenantCode, "metric-records", dashboardCode, query],
    queryFn: ({ signal }) =>
      loadMetricRecords(tenantCode, dashboardCode, query, signal),
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  if (records.isFetching) return <Skeleton active />;
  if (records.isError || !records.data)
    return (
      <Alert
        type="error"
        showIcon
        title="明细暂时无法加载"
        description="若工作台版本或权限已变更，请刷新页面。"
        action={<Button onClick={() => void records.refetch()}>重试</Button>}
      />
    );
  const { items, hasMore } = records.data;
  if (!items.length) return <p>当前没有符合该指标条件的记录。</p>;
  return (
    <>
      <p className={styles.help}>
        {hasMore
          ? "仅显示最近更新的 20 条记录"
          : `共 ${items.length} 条记录，按最近更新排序`}
        {widget.source?.valueLabel ? ` · ${widget.source.valueLabel}` : ""}
      </p>
      <ul className={styles.detailsList}>
        {items.map((record) => (
          <li key={record.id}>
            <Link
              prefetch={false}
              href={sourceRecordHref(
                tenantCode,
                widget.objectCode,
                record.id,
                source,
              )}
            >
              <span>{record.title}</span>
              {record.value !== null ? (
                <strong data-numeric>
                  {formatDashboardValue(
                    Number(record.value),
                    widget.data.format ??
                      (widget.source?.money ? "MONEY" : "NUMBER"),
                  )}
                </strong>
              ) : null}
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
