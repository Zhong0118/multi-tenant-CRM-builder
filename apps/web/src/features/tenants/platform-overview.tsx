"use client";

import { ArrowRightOutlined } from "@ant-design/icons";
import type { components } from "@crm/contracts";
import { StatusTag } from "@/components/workbench/status-tag";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { StatePanel } from "@/components/workbench/state-panel";
import { DataPanel } from "@/components/workbench/surface";

import { actionLabel } from "@/features/platform/audit-labels";

import page from "@/components/layout/page.module.css";
import styles from "./platform-overview.module.css";
import { tenantsHref } from "./tenant-navigation";
import { tenantNextStep } from "./tenant-next-step";
import {
  type TenantStatus,
  TenantStatusTag,
  tenantStatusText,
} from "./tenant-status";

type PlatformTenantSummary = components["schemas"]["PlatformTenantSummaryDto"];
type PlatformTenantPage =
  components["schemas"]["PlatformTenantPageResponseDto"];
type AuditItem = components["schemas"]["PlatformAuditItemDto"];

export function PlatformOverview({
  summary,
  tenants,
  latestChange,
  earlierChanges = [],
  services,
}: {
  summary: PlatformTenantSummary;
  tenants: PlatformTenantPage;
  services?: components["schemas"]["RuntimeServiceStatusDto"][] | null;
  earlierChanges?: AuditItem[];
  latestChange?: AuditItem | null | "unavailable";
}) {
  return (
    <>
      <PageHeader
        title="平台总览"
        extra={
          summary.total > 0 && (
            <Link href="/platform/tenants/new" className={page.primary}>
              新增公司
            </Link>
          )
        }
      />
      <div className={styles.grid}>
        <div className={styles.main}>
          {summary.total === 0 ? (
            <StatePanel
              title="还没有公司"
              description="创建第一家公司草稿，并邀请首位公司管理员。"
              action={
                <Link href="/platform/tenants/new" className={page.primary}>
                  新增公司
                </Link>
              }
            />
          ) : (
            <>
              <nav aria-label="按状态查看公司" className={styles.kpis}>
                <Kpi value={summary.total} hint="全部工作空间" />
                <Kpi
                  status="DRAFT"
                  value={summary.draft}
                  hint="尚未启用"
                  tone={summary.draft ? "warning" : undefined}
                />
                <Kpi
                  status="ACTIVE"
                  value={summary.active}
                  hint="成员可进入"
                  tone={summary.active ? "success" : undefined}
                />
                <Kpi
                  status="SUSPENDED"
                  value={summary.suspended}
                  hint="成员暂不可进入"
                  tone={summary.suspended ? "warning" : undefined}
                />
                <Kpi
                  status="CLOSED"
                  value={summary.closed}
                  hint="不能重新启用"
                />
              </nav>
              <RecentTenants tenants={tenants} />
            </>
          )}
        </div>
        <aside className={styles.rail}>
          {summary.total > 0 && (
            <section className={styles.actions} aria-label="平台待办">
              <div>
                <h2>待处理事项</h2>
              </div>
              <ActionItem
                href={tenantsHref({ status: "DRAFT" })}
                count={summary.draft}
                title={`${summary.draft} 家草稿公司`}
                hint="核对管理员邀请与启用条件"
                none="没有待开通的草稿公司"
              />
              <ActionItem
                href={tenantsHref({ status: "SUSPENDED" })}
                count={summary.suspended}
                title={`${summary.suspended} 家暂停公司`}
                hint="查看公司日志与暂停原因"
                none="没有暂停的公司"
              />
            </section>
          )}
          <section className={styles.actions} aria-label="运行服务">
            <div>
              <h2>运行状态</h2>
              <Link href="/platform/settings">系统设置</Link>
            </div>
            {services?.length ? (
              services.map((service) => (
                <div key={service.key}>
                  <div>
                    {service.label}
                    {service.status === "ACTION_REQUIRED" && (
                      <span className={styles.serviceIssue}>
                        {service.detail}
                      </span>
                    )}
                  </div>
                  <StatusTag
                    tone={
                      service.status === "ACTION_REQUIRED"
                        ? "warning"
                        : service.status === "READY"
                          ? "success"
                          : "neutral"
                    }
                  >
                    {service.status === "DEVELOPMENT"
                      ? "开发模式"
                      : service.status === "ACTION_REQUIRED"
                        ? "需处理"
                        : service.key === "database" || service.key === "redis"
                          ? "已就绪"
                          : "已配置"}
                  </StatusTag>
                </div>
              ))
            ) : (
              <p>暂时无法读取服务状态</p>
            )}
          </section>
          <section className={styles.actions} aria-label="近期变更">
            <div>
              <h2>近期变更</h2>
              <Link href="/platform/audit">日志中心</Link>
            </div>
            <Link href="/platform/audit">
              <strong className={styles.srOnly}>最近一次变更</strong>
              <span>{latestChangeText(latestChange)}</span>
            </Link>
            {earlierChanges.map((item) => (
              <p key={item.id}>{latestChangeText(item)}</p>
            ))}
          </section>
        </aside>
      </div>
    </>
  );
}

function ActionItem({
  href,
  count,
  title,
  hint,
  none,
}: {
  href: string;
  count: number;
  title: string;
  hint: string;
  none: string;
}) {
  if (!count)
    return (
      <div className={styles.quiet}>
        <strong>{none}</strong>
      </div>
    );
  return (
    <Link href={href}>
      <strong>{title}</strong>
      <span>{hint}</span>
    </Link>
  );
}

function latestChangeText(
  change: AuditItem | null | "unavailable" | undefined,
) {
  if (change === "unavailable") return "暂时无法读取，去日志中心查看";
  if (!change) return "还没有日志";
  const who =
    change.actorName ??
    (change.actorType === "SYSTEM" ? "系统" : "已删除的账号");
  const where = change.tenantName ? `${change.tenantName} · ` : "";
  return `${where}${who} ${actionLabel(change.action)}，${formatWhen(change.createdAt)}`;
}

function formatWhen(value: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(value));
}

function Kpi({
  status,
  value,
  hint,
  tone,
}: {
  status?: TenantStatus;
  value: number;
  hint: string;
  tone?: "success" | "warning";
}) {
  const content = (
    <>
      <div className={styles.kpiLabel}>
        {status ? tenantStatusText(status) : "公司总数"}
        {value > 0 && <ArrowRightOutlined aria-hidden />}
      </div>
      <div className={styles.kpiValue} data-numeric>
        {value} <span>家</span>
      </div>
      <div className={styles.kpiHint}>{hint}</div>
    </>
  );
  if (!value) return <div className={styles.kpi}>{content}</div>;
  return (
    <Link
      href={tenantsHref({ status })}
      className={`${styles.kpi} ${tone ? styles[`kpi${capitalize(tone)}`] : ""}`}
    >
      {content}
    </Link>
  );
}

function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function RecentTenants({ tenants }: { tenants: PlatformTenantPage }) {
  const router = useRouter();
  const rows = tenants.items.slice(0, 8);
  const detailHref = (id: string) => `/platform/tenants/${id}?from=overview`;

  return (
    <DataPanel ariaLabel="最近创建的公司" className={styles.section}>
      <div className={styles.sectionHeading}>
        <div>
          <h2>最近创建的公司</h2>
          <p>按创建时间排列，最多显示 8 家</p>
        </div>
        <Link href="/platform/tenants">查看全部</Link>
      </div>
      <div className={styles.tableScroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>公司</th>
              <th>状态</th>
              <th>在职管理员</th>
              <th>下一步</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((tenant) => (
              <tr
                key={tenant.id}
                onClick={() => router.push(detailHref(tenant.id))}
              >
                <td>
                  <Link
                    href={detailHref(tenant.id)}
                    className={styles.nameLink}
                    onClick={(event) => event.stopPropagation()}
                  >
                    {tenant.name}
                  </Link>
                  <code className={styles.code}>{tenant.code}</code>
                </td>
                <td>
                  <TenantStatusTag status={tenant.status} />
                </td>
                <td data-numeric>{tenant.activeAdminCount}</td>
                <td className={styles.nextStep}>{tenantNextStep(tenant)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </DataPanel>
  );
}
