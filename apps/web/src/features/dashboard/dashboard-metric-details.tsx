"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RightOutlined } from "@ant-design/icons";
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

type Card = Extract<DashboardRuntimeWidget, { type: "METRIC"; state: "READY" }>;
type Distribution = Extract<
  DashboardRuntimeWidget,
  { type: "STATUS_DISTRIBUTION"; state: "READY" }
>;
type Option = Distribution["data"]["items"][number];
type Position = { optionKey?: string; cursors: string[] };

export type DetailScope = {
  tenantCode: string;
  dashboardCode: string;
  publicationId: string;
  period: DashboardRuntime["period"];
};

type MetricDetailsProps = DetailScope &
  (
    | { widget: Card; children?: never }
    | {
        widget: Distribution;
        children: (renderValue: (item: Option) => ReactNode) => ReactNode;
      }
  );

export function MetricDetails(props: MetricDetailsProps) {
  const { tenantCode, publicationId, period } = props;
  return (
    <DetailDrawer
      key={`${tenantCode}:${publicationId}:${period.from}:${period.to}`}
      {...props}
    />
  );
}

function DetailDrawer(props: MetricDetailsProps) {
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
  const [position, setPosition] = useState<Position | null>(
    () => client.getQueryData<Position>(returnKey) ?? null,
  );
  useEffect(() => {
    client.removeQueries({ queryKey: returnKey, exact: true });
  }, [client, returnKey]);
  const { widget } = props;
  const option =
    widget.type === "STATUS_DISTRIBUTION"
      ? widget.data.items.find((item) => item.optionKey === position?.optionKey)
      : undefined;
  const total = widget.type === "METRIC" ? widget.data.value : option?.value;
  const open = position !== null && total !== undefined;
  const format =
    (widget.type === "METRIC" && widget.data.format) ||
    (widget.source?.money ? "MONEY" : "NUMBER");
  // Returning from a record can open this drawer before its trigger has
  // ever had focus. A quick dismissal can also skip the closing animation.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) trigger.current?.focus();
    wasOpen.current = open;
  }, [open]);
  function renderTrigger(item?: Option) {
    const value = item ? formatDashboardValue(item.value, format) : undefined;
    return (
      <button
        ref={(node) => {
          if (node && position && item?.optionKey === position.optionKey)
            trigger.current = node;
        }}
        className={item ? styles.groupButton : styles.detailsButton}
        type="button"
        aria-label={
          item
            ? `查看${widget.title}中${item.label}的明细，${value}`
            : `查看${widget.title}明细`
        }
        aria-haspopup="dialog"
        onClick={(event) => {
          trigger.current = event.currentTarget;
          setPosition({ optionKey: item?.optionKey, cursors: [] });
        }}
      >
        {item ? (
          <>
            {value}
            <RightOutlined aria-hidden />
          </>
        ) : (
          <RightOutlined aria-hidden />
        )}
      </button>
    );
  }
  return (
    <>
      {props.children ? props.children(renderTrigger) : renderTrigger()}
      <Drawer
        title={`${widget.title} · ${option?.label ?? "记录明细"}`}
        open={open}
        onClose={() => setPosition(null)}
        focusable={{ focusTriggerAfterClose: false }}
        destroyOnHidden
        size={OVERLAY_SIZE.narrow}
      >
        {open ? (
          <MetricRecords
            tenantCode={props.tenantCode}
            dashboardCode={props.dashboardCode}
            publicationId={props.publicationId}
            period={props.period}
            widget={widget}
            value={total}
            format={format}
            optionKey={position.optionKey}
            source={source}
            cursors={position.cursors}
            setPage={(cursors) => setPosition({ ...position, cursors })}
            rememberPage={() => client.setQueryData(returnKey, position)}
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
  format,
  value,
  optionKey,
  source,
  cursors,
  setPage,
  rememberPage,
}: DetailScope & {
  widget: Card | Distribution;
  format: NonNullable<Card["data"]["format"]>;
  value: number | null;
  optionKey?: string;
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
    ...(optionKey !== undefined ? { optionKey } : {}),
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
          <strong data-numeric>{formatDashboardValue(value, format)}</strong>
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
