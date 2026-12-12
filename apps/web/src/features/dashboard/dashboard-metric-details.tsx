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
import {
  dashboardMeasureLabel,
  formatDashboardValue,
} from "./dashboard-value-format";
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
  period: { from, to, timezone },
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
  const format =
    widget.data.format ?? (widget.source?.money ? "MONEY" : "NUMBER");
  const measure = widget.source
    ? dashboardMeasureLabel(widget.source)
    : undefined;
  const followsPeriod = !!widget.source?.periodFields.length;
  const day = new Intl.DateTimeFormat("zh-CN", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  // The end instant is excluded, including local midnight.
  const range = followsPeriod
    ? `${day.format(Date.parse(from))} 至 ${day.format(Date.parse(to) - 1)} · ${timezone}`
    : "不随工作台时段变化";
  return (
    <>
      <section className={styles.metricSummary} aria-label="指标汇总">
        <div>
          <span>
            {followsPeriod ? "本期" : ""}
            {measure ?? "指标值"}
          </span>
          <strong data-numeric>
            {formatDashboardValue(widget.data.value, format)}
          </strong>
        </div>
        <span>{range}</span>
        {followsPeriod && (
          <span>日期字段含首尾两天，日期时间字段按实际时段统计</span>
        )}
      </section>
      <p className={styles.help}>
        {!items.length
          ? "当前没有符合该指标条件的记录。"
          : hasMore
            ? "仅显示最近更新的 20 条记录"
            : `共 ${items.length} 条记录，按最近更新排序，最多显示 20 条`}
      </p>
      {items.length ? (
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
                    {formatDashboardValue(Number(record.value), format)}
                  </strong>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
