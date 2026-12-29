"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { LeftOutlined, ReloadOutlined } from "@ant-design/icons";
import { Button } from "antd";

import { StatePanel } from "@/components/workbench/state-panel";

import type { DashboardListItem, DashboardRuntime } from "./dashboard-types";
import {
  WORKBENCH_PERIOD_PRESETS,
  statisticsPath,
  workbenchPath,
  workbenchPeriodHref,
  workbenchPeriodPreset,
  workbenchPeriodRange,
} from "./workbench-period";
import styles from "./workbench.module.css";

export function WorkbenchOverviewFailure({ requestId }: { requestId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <StatePanel
      tone="error"
      title="工作台概览暂时无法加载"
      description={`请重试加载概览。请求编号：${requestId}`}
      action={
        <Button
          icon={<ReloadOutlined aria-hidden />}
          loading={pending}
          onClick={() => startTransition(() => router.refresh())}
        >
          重试工作台概览
        </Button>
      }
    />
  );
}

export function WorkbenchPeriodNav({
  pathname,
  period,
  publication,
}: {
  pathname: string;
  period: DashboardRuntime["period"];
  publication?: { number: number; publishedAt: string };
}) {
  // Anchor the preset links to the range the page was rendered with, never to a
  // clock read during render: the server and the client would otherwise produce
  // different hrefs and React would report a hydration mismatch.
  const anchor = new Date(period.to);
  const current = workbenchPeriodPreset(period, period.timezone);
  return (
    <nav
      className={styles.periodNav}
      aria-label="工作台统计时段"
      title="适用于趋势图和设置了“跟随工作台时段”的组件。"
    >
      <PeriodLabel period={period} publication={publication} />
      <span className={styles.presets}>
        {WORKBENCH_PERIOD_PRESETS.map((preset) => (
          <Link
            prefetch={false}
            key={preset.key}
            href={workbenchPeriodHref(
              pathname,
              workbenchPeriodRange(preset.key, period.timezone, anchor),
            )}
            aria-current={current === preset.key ? "true" : undefined}
          >
            {preset.label}
          </Link>
        ))}
      </span>
    </nav>
  );
}

export function WorkbenchSwitcher({
  tenantCode,
  currentCode,
  dashboards,
  period,
  statistics,
}: {
  tenantCode: string;
  currentCode?: string;
  dashboards?: DashboardListItem[];
} & (
  | { period: DashboardRuntime["period"]; statistics?: never }
  | {
      period?: never;
      statistics: { period: DashboardRuntime["period"]; compare: boolean };
    }
)) {
  const visible = (dashboards ?? []).filter(
    (dashboard) => dashboard.status === "ACTIVE",
  );
  const choices =
    visible.length === 1 && visible[0].code === currentCode ? [] : visible;
  if (!statistics && !choices.length) return null;
  const workbenchHref = (code?: string) =>
    workbenchPeriodHref(
      workbenchPath(tenantCode, code),
      statistics ? statistics.period : period,
    );
  return (
    <nav className={styles.workbenchSwitcher} aria-label="工作台">
      {statistics && (
        <Link
          prefetch={false}
          className={styles.backLink}
          href={workbenchHref(currentCode)}
        >
          <LeftOutlined aria-hidden />
          返回工作台
        </Link>
      )}
      {choices.length ? (
        <span className={styles.presets}>
          {choices.map((dashboard) => (
            <Link
              prefetch={false}
              key={dashboard.code}
              href={
                statistics
                  ? statisticsPath(
                      tenantCode,
                      dashboard.code,
                      statistics.period,
                      statistics.compare,
                    )
                  : workbenchHref(dashboard.code)
              }
              aria-current={dashboard.code === currentCode ? "page" : undefined}
            >
              {dashboard.name}
            </Link>
          ))}
        </span>
      ) : null}
    </nav>
  );
}

export function PeriodLabel({
  period,
  publication,
}: {
  period: DashboardRuntime["period"];
  publication?: { number: number; publishedAt: string };
}) {
  return (
    <span className={styles.period}>
      {formatDate(period.from, period.timezone)} 至{" "}
      {formatDate(Date.parse(period.to) - 1, period.timezone)}
      {publication ? (
        <small>
          {" "}
          · 工作台于 {formatDate(publication.publishedAt, period.timezone)}发布
        </small>
      ) : null}
    </span>
  );
}

function formatDate(value: string | number, timeZone: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone,
    month: "long",
    day: "numeric",
  }).format(new Date(value));
}
