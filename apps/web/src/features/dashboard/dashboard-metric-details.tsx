"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Drawer, Skeleton } from "antd";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { OVERLAY_SIZE } from "@/components/feedback/overlay-size";
import { toApiError } from "@/lib/api/api-error";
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
import { workbenchPeriodHref } from "./workbench-period";
import styles from "./dashboard-analysis.module.css";

type MetricDetailsProps = {
  tenantCode: string;
  dashboardCode: string;
  publicationId: string;
  period: DashboardRuntime["period"];
  widget: Extract<DashboardRuntimeWidget, { type: "METRIC"; state: "READY" }>;
};

export function MetricDetails(props: MetricDetailsProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const client = useQueryClient();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  // Pin rolling periods to the exact instants the user inspected.
  const source = workbenchPeriodHref(`${pathname}?${search}`, props.period);
  const returnKey = useMemo(
    () => [
      "workspace",
      props.tenantCode,
      "metric-return",
      source,
      props.publicationId,
      props.widget.id,
    ],
    [props.tenantCode, source, props.publicationId, props.widget.id],
  );
  // A short-lived, single-use return marker. Never cache rows for navigation.
  const [cursors, setCursors] = useState<string[] | null>(
    () => client.getQueryData<string[]>(returnKey) ?? null,
  );
  useEffect(() => {
    client.removeQueries({ queryKey: returnKey, exact: true });
  }, [client, returnKey]);
  const open = cursors !== null;
  // Returning from a record can open this drawer before its trigger has
  // ever had focus. A quick dismissal can also skip the closing animation.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) trigger.current?.focus();
    wasOpen.current = open;
  }, [open]);
  return (
    <>
      <button
        ref={trigger}
        className={styles.detailsButton}
        type="button"
        aria-label={`查看${props.widget.title}明细`}
        aria-haspopup="dialog"
        onClick={() => setCursors([])}
      >
        查看明细
      </button>
      <Drawer
        title={`${props.widget.title} · 记录明细`}
        open={open}
        onClose={() => setCursors(null)}
        focusable={{ focusTriggerAfterClose: false }}
        destroyOnHidden
        size={OVERLAY_SIZE.narrow}
      >
        {open ? (
          <MetricRecords
            {...props}
            source={source}
            cursors={cursors}
            setPage={setCursors}
            rememberPage={() => client.setQueryData(returnKey, cursors)}
          />
        ) : null}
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
  source,
  cursors,
  setPage,
  rememberPage,
}: MetricDetailsProps & {
  source: string;
  cursors: string[];
  setPage: (cursors: string[]) => void;
  rememberPage: () => void;
}) {
  const router = useRouter();
  const cursor = cursors.at(-1);
  const query = {
    from,
    to,
    widgetId: widget.id,
    publicationId,
    ...(cursor ? { cursor } : {}),
  };
  const records = useQuery({
    queryKey: ["workspace", tenantCode, "metric-records", dashboardCode, query],
    queryFn: ({ signal }) =>
      loadMetricRecords(tenantCode, dashboardCode, query, signal),
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  // Loading unmounts the active pager. Keep Tab inside the drawer without
  // taking focus back from someone who already moved to another control.
  const restoreFocus = useRef(false);
  function changePage(next: string[]) {
    restoreFocus.current = true;
    setPage(next);
  }
  function focusResult(node: HTMLElement | null) {
    if (!node || !restoreFocus.current) return;
    restoreFocus.current = false;
    if (document.activeElement === document.body)
      node.focus({ preventScroll: true });
  }
  if (records.isFetching) return <Skeleton active />;
  if (records.isError || !records.data) {
    const { status, requestId } = toApiError(records.error);
    const unavailable = [401, 403, 404].includes(status);
    const expired = status === 400 && cursor;
    return (
      <Alert
        type="error"
        showIcon
        title={
          unavailable
            ? "工作台版本或访问权限已变更"
            : expired
              ? "翻页位置已失效"
              : "明细暂时无法加载"
        }
        description={
          requestId !== "req_unknown" ? `请求编号 ${requestId}` : undefined
        }
        action={
          <Button
            ref={focusResult}
            onClick={() => {
              if (unavailable) return router.refresh();
              if (expired) return changePage([]);
              restoreFocus.current = true;
              void records.refetch();
            }}
          >
            {unavailable ? "刷新页面" : expired ? "返回第一页" : "重试"}
          </Button>
        }
      />
    );
  }
  const { items, nextCursor } = records.data;
  const paged = !!cursor || !!nextCursor;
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
    <div className={styles.detailsContent}>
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
      <p className={styles.help} role="status" tabIndex={-1} ref={focusResult}>
        {!items.length
          ? cursor
            ? "记录已变化，本页暂无可见记录。"
            : "当前没有符合该指标条件的记录。"
          : `${paged ? "本页" : "共"} ${items.length} 条记录，按最近更新排序`}
      </p>
      {items.length ? (
        <ul className={styles.detailsList}>
          {items.map((record) => (
            <li key={record.id}>
              <Link
                prefetch={false}
                onNavigate={rememberPage}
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
      {paged && (
        <nav className={styles.detailsPager} aria-label="明细翻页">
          <Button
            disabled={!cursor}
            onClick={() => changePage(cursors.slice(0, -1))}
          >
            上一页
          </Button>
          <span data-numeric aria-live="polite">
            第 {cursors.length + 1} 页
          </span>
          <Button
            disabled={!nextCursor}
            onClick={() => nextCursor && changePage([...cursors, nextCursor])}
          >
            下一页
          </Button>
        </nav>
      )}
    </div>
  );
}
