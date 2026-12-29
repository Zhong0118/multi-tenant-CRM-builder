"use client";

import Link from "next/link";

import { PersonalFollowUpWorkbench } from "@/features/follow-ups/follow-up-workbench";
import { PageHeader } from "@/components/layout/page-header";
import type { RuntimeObjectNavigation } from "@/features/objects/object-types";

import type { DashboardRuntimeResult } from "./dashboard-types";
import { DashboardRenderer } from "./dashboard-renderer";
import { TeamAttention } from "./team-attention";
import { WorkbenchPeriodNav, WorkbenchSwitcher } from "./workbench-chrome";
import { BusinessObjectBar } from "./workbench-elements";
import {
  dashboardSettingsPath,
  statisticsPath,
  workbenchPath,
} from "./workbench-period";
import styles from "./workbench.module.css";
import page from "@/components/layout/page.module.css";

export function AdminWorkbench({
  tenantCode,
  overview,
  businessObjects,
}: {
  tenantCode: string;
  tenantName: string;
  userName: string;
  overview: DashboardRuntimeResult;
  businessObjects: RuntimeObjectNavigation[];
}) {
  return (
    <div className={styles.workbench}>
      <PageHeader
        title={overview.title}
        extra={
          <>
            <Link
              className={page.secondary}
              href={dashboardSettingsPath(tenantCode, overview.dashboardCode)}
            >
              配置工作台
            </Link>
            <Link
              className={page.secondary}
              href={statisticsPath(
                tenantCode,
                overview.dashboardCode,
                overview.period,
              )}
            >
              数据分析
            </Link>
          </>
        }
      />
      <TeamAttention tenantCode={tenantCode} />

      <div className={styles.workbenchChrome}>
        <div className={styles.sectionHead}>
          <h2>经营数据</h2>
        </div>
        <WorkbenchSwitcher
          tenantCode={tenantCode}
          currentCode={overview.dashboardCode}
          dashboards={overview.dashboards}
          period={overview.period}
        />
        <WorkbenchPeriodNav
          pathname={workbenchPath(tenantCode, overview.dashboardCode)}
          period={overview.period}
          publication={overview.publication}
        />
      </div>
      <DashboardRenderer tenantCode={tenantCode} runtime={overview} />
      <PersonalFollowUpWorkbench tenantCode={tenantCode} showGoals={false} />
      <BusinessObjectBar
        tenantCode={tenantCode}
        objects={businessObjects}
        role="TENANT_ADMIN"
      />
    </div>
  );
}
