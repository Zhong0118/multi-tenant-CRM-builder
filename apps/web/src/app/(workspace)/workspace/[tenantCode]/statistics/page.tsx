import Link from "next/link";

import { Page } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { StatePanel } from "@/components/workbench/state-panel";
import { DashboardRenderer } from "@/features/dashboard/dashboard-renderer";
import {
  dashboardOverviewQuery,
  loadWorkspaceDashboardOverview,
} from "@/features/dashboard/dashboard-server";
import {
  WorkbenchOverviewFailure,
  WorkbenchPeriodNav,
  WorkbenchSwitcher,
} from "@/features/dashboard/workbench-chrome";
import {
  dashboardSettingsPath,
  statisticsPath,
} from "@/features/dashboard/workbench-period";
import { SourceReturnFocus } from "@/features/records/source-return-focus";
import { requireWorkspace } from "@/lib/auth/require-workspace";
import page from "@/components/layout/page.module.css";
import styles from "@/features/dashboard/dashboard-analysis.module.css";

export default async function StatisticsPage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantCode: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { tenantCode } = await params;
  const search = await searchParams;
  const requested =
    typeof search.dashboardCode === "string" &&
    /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(search.dashboardCode)
      ? search.dashboardCode
      : undefined;
  const compare = search.compare === "1";
  const [workspace, result] = await Promise.all([
    requireWorkspace(tenantCode),
    loadWorkspaceDashboardOverview(tenantCode, requested, {
      ...dashboardOverviewQuery(search),
      ...(compare ? { compare: "previous" } : {}),
    }),
  ]);
  const { overview, overviewFailure } = result;
  const admin = workspace.role === "TENANT_ADMIN";
  const code = overview?.dashboardCode;
  const hasPeriod = overview?.widgets.some(
    (widget) =>
      widget.state === "READY" &&
      (widget.type === "TREND" || !!widget.source?.periodFields.length),
  );
  const comparable = overview?.widgets.some(
    (widget) =>
      widget.type === "METRIC" &&
      widget.state === "READY" &&
      widget.source?.periodFields.length,
  );
  return (
    <Page>
      <SourceReturnFocus tenantCode={tenantCode} heading="h1">
        <PageHeader
          title="数据分析"
          description={
            overview?.state === "READY"
              ? `${overview.title} · ${overview.period.timezone} · 仅统计可见记录`
              : workspace.tenantName
          }
          extra={
            admin ? (
              <Link
                className={page.secondary}
                href={dashboardSettingsPath(tenantCode, code)}
              >
                配置工作台
              </Link>
            ) : null
          }
        />
        {overviewFailure ? (
          <WorkbenchOverviewFailure requestId={overviewFailure.requestId} />
        ) : (
          <>
            <div className={styles.toolbar}>
              <WorkbenchSwitcher
                tenantCode={tenantCode}
                currentCode={code}
                dashboards={overview.dashboards?.filter(
                  (item) => item.hasPublishedVersion,
                )}
                statistics={{ period: overview.period, compare }}
              />
              <div className={styles.periodControls}>
                {hasPeriod ? (
                  <WorkbenchPeriodNav
                    pathname={statisticsPath(
                      tenantCode,
                      code,
                      undefined,
                      compare,
                    )}
                    period={overview.period}
                  />
                ) : null}
                {comparable ? (
                  <Link
                    prefetch={false}
                    className={styles.compare}
                    aria-current={compare ? "true" : undefined}
                    href={statisticsPath(
                      tenantCode,
                      code,
                      overview.period,
                      !compare,
                    )}
                  >
                    {compare ? "关闭上期对比" : "对比上期"}
                  </Link>
                ) : null}
              </div>
            </div>
            {comparable && compare ? (
              <p className={styles.help}>
                仅对比跟随时段的指标。上期紧邻本期。日期字段按公司时区计入所示首尾两天，日期时间字段按实际时长计算。
              </p>
            ) : null}
            {overview.state === "UNCONFIGURED" || !overview.widgets.length ? (
              <StatePanel
                title="当前没有可查看的分析组件"
                description={
                  admin
                    ? "在工作台配置中选择业务表、添加组件并发布，或切换到其他已发布的工作台。"
                    : "请联系公司管理员确认工作台发布状态和业务表权限。"
                }
              />
            ) : (
              <DashboardRenderer tenantCode={tenantCode} runtime={overview} />
            )}
          </>
        )}
      </SourceReturnFocus>
    </Page>
  );
}
