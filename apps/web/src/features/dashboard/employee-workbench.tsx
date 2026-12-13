"use client";

import { PersonalFollowUpWorkbench } from "@/features/follow-ups/follow-up-workbench";
import { PageHeader } from "@/components/layout/page-header";
import type { RuntimeObjectNavigation } from "@/features/objects/object-types";

import type { DashboardRuntimeResult } from "./dashboard-types";
import { DashboardRenderer } from "./dashboard-renderer";
import { WorkbenchPeriodNav, WorkbenchSwitcher } from "./workbench-chrome";
import { BusinessObjectBar } from "./workbench-elements";
import { statisticsPath, workbenchPath } from "./workbench-period";
import styles from "./workbench.module.css";
import page from "@/components/layout/page.module.css";
import Link from "next/link";

export function EmployeeWorkbench({
  tenantCode,
  userName,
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
        title="我的工作台"
        extra={
          <Link
            className={page.primary}
            href={statisticsPath(
              tenantCode,
              overview.dashboardCode,
              overview.period,
            )}
          >
            数据分析
          </Link>
        }
        description={
          <>
            {`${userName}，`}
            <span>数据只显示你当前有权查看的结果。</span>
          </>
        }
      />
      <PersonalFollowUpWorkbench tenantCode={tenantCode} />
      <div className={styles.workbenchChrome}>
        <h2 className={styles.sectionTitle}>{overview.title}</h2>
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
      <BusinessObjectBar
        tenantCode={tenantCode}
        objects={businessObjects}
        role="EMPLOYEE"
      />
    </div>
  );
}
