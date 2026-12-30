"use client";

import {
  CheckCircleOutlined,
  ReloadOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import type { components } from "@crm/contracts";
import { Button } from "antd";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";

import { PageSection } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { EmptyState } from "@/components/workbench/empty-state";
import { InfoTip } from "@/components/workbench/info-tip";
import {
  stackedCell,
  stackedTable,
} from "@/components/workbench/stacked-table";
import { StatusTag } from "@/components/workbench/status-tag";
import { DataPanel } from "@/components/workbench/surface";

import { serviceBadge } from "./runtime-status";
import styles from "./platform-operations.module.css";

type Schemas = components["schemas"];

type OperationPage = Schemas["PlatformOperationPageDto"];
type RuntimeStatus = Schemas["RuntimeStatusDto"];

export function PlatformOperationsView({ data }: { data: OperationPage }) {
  return (
    <div className={styles.page}>
      <PageHeader
        title="平台操作记录"
        count={data.total}
        status={
          <InfoTip label="平台操作记录说明">
            业务模板为各公司生成业务表草稿的记录。只记录已生成的草稿；草稿是否发布，由公司管理员决定。
          </InfoTip>
        }
      />
      <DataPanel className={styles.tablePanel} ariaLabel="平台操作记录">
        {data.items.length ? (
          <div className={styles.tableScroll}>
            <table className={`${styles.table} ${stackedTable}`}>
              <thead>
                <tr>
                  <th>完成时间</th>
                  <th>操作</th>
                  <th>目标公司</th>
                  <th>结果</th>
                  <th>操作者</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((item) => (
                  <tr key={item.id}>
                    <td
                      className={styles.time}
                      {...stackedCell({ label: "完成" })}
                    >
                      {formatDate(item.appliedAt)}
                    </td>
                    <td className={styles.operation}>
                      <strong>
                        应用「{item.templateName}」v{item.templateVersionNo}
                      </strong>
                    </td>
                    <td {...stackedCell({ label: "公司" })}>
                      <Link href={`/platform/tenants/${item.tenantId}`}>
                        {item.tenantName}
                      </Link>
                      <small>{item.tenantCode}</small>
                    </td>
                    <td {...stackedCell({ label: "结果" })}>
                      <StatusTag tone="success">已生成</StatusTag>
                      <small>{item.objectCount} 张业务表草稿</small>
                    </td>
                    <td {...stackedCell({ label: "操作者" })}>
                      {item.appliedByName}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            title="还没有模板应用记录"
            hint="在草稿公司的详情页可以应用已发布的模板，也可以由公司管理员手工创建业务表。"
            action={
              <Link href="/platform/tenants?status=DRAFT">查看草稿公司</Link>
            }
          />
        )}
        <PagePager
          basePath="/platform/jobs"
          page={data.page}
          limit={data.limit}
          total={data.total}
          query={{}}
        />
      </DataPanel>
    </div>
  );
}

export function PlatformSettingsView({
  status,
  checkedAt,
  governance,
}: {
  status: RuntimeStatus;
  governance?: React.ReactNode;
  /** When the server read the status, so server and browser render the same time. */
  checkedAt: string;
}) {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const response = status.apiResponse;
  const worker = status.services.find((item) => item.key === "importWorker");
  const workerBadge = worker && serviceBadge(worker);
  const dependencies = status.services.filter(
    (item) => item.key !== "importWorker",
  );
  const ready = dependencies.filter((item) => item.status === "READY");
  const issues = dependencies
    .filter((item) => item.status !== "READY")
    .sort(
      (a, b) =>
        Number(b.status === "ACTION_REQUIRED") -
        Number(a.status === "ACTION_REQUIRED"),
    );
  const attention = issues.length + Number(worker?.status !== "READY");
  return (
    <div className={styles.page}>
      <PageHeader
        title="系统设置"
        status={governance ? undefined : <StatusTag>只读</StatusTag>}
        // Only the read-only view needs a line: why nothing here is editable.
        description={
          governance
            ? undefined
            : "服务由服务器环境配置，账号策略随系统版本发布。"
        }
      />

      <PageSection
        title="系统运行中心"
        description={
          <span aria-live="polite">
            {status.environment === "production"
              ? "生产环境"
              : status.environment === "development"
                ? "开发环境"
                : status.environment}
            {" · "}北京时间 {formatClock(checkedAt)} 检测
          </span>
        }
        extra={
          <>
            {attention ? (
              <StatusTag tone="warning">{attention} 项需要留意</StatusTag>
            ) : (
              <StatusTag tone="success">全部就绪</StatusTag>
            )}
            {governance && (
              <Button
                icon={<ReloadOutlined aria-hidden />}
                loading={refreshing}
                onClick={() => startTransition(() => router.refresh())}
              >
                {refreshing ? "正在检测" : "刷新状态"}
              </Button>
            )}
          </>
        }
      >
        <div aria-busy={refreshing} role="group" aria-label="运行服务">
          <dl className={styles.signals}>
            <div>
              <dt>API 响应 P95</dt>
              <dd className={styles.reading}>
                {response?.p95Ms == null ? "暂无样本" : `${response.p95Ms} ms`}
              </dd>
              <dd>
                {response?.count
                  ? `近 5 分钟 · 最近 ${response.count} 次请求中，95% 在此时间内完成`
                  : "近 5 分钟没有可用数据"}
              </dd>
            </div>
            <div>
              <dt>{worker?.label ?? "后台导入"}心跳</dt>
              <dd className={styles.reading} data-tone={workerBadge?.tone}>
                {worker?.status === "READY" && (
                  <CheckCircleOutlined aria-hidden />
                )}
                {worker?.status === "ACTION_REQUIRED" && (
                  <WarningOutlined aria-hidden />
                )}
                {workerBadge?.label ?? "暂无状态"}
              </dd>
              <dd>{worker?.detail ?? "未获取导入进程状态，请稍后刷新。"}</dd>
            </div>
          </dl>
          {issues.length > 0 && (
            <ul className={styles.issues} aria-label="待检查的服务">
              {issues.map((service) => {
                const badge = serviceBadge(service);
                return (
                  <li key={service.key}>
                    <strong>{service.label}</strong>
                    <StatusTag tone={badge.tone}>{badge.label}</StatusTag>
                    <span className={styles.serviceDetail}>
                      {service.detail}
                      {service.key === "database" &&
                        service.status === "ACTION_REQUIRED" &&
                        "请检查数据库连接后刷新。"}
                      {service.key === "redis" &&
                        service.status === "ACTION_REQUIRED" &&
                        "请检查 Redis 服务和连接配置。"}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {ready.length > 0 && (
            <ul className={styles.ready} aria-label="正常服务">
              {ready.map((service) => (
                <li key={service.key}>
                  <CheckCircleOutlined aria-hidden />
                  {service.label}
                  <span>{serviceBadge(service).label}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </PageSection>
      {governance}

      <PageSection
        title="账号与数据保留"
        description="后端当前执行的策略，随系统版本更新。"
      >
        <dl className={styles.policyList}>
          <Policy
            label="登录有效期"
            value={`${status.policies.sessionTtlDays} 天`}
          />
          <Policy
            label="登录历史保留"
            value={`${status.policies.sessionHistoryRetentionDays} 天`}
          />
          <Policy
            label="验证码有效期"
            value={`${status.policies.verificationTtlMinutes} 分钟`}
          />
          <Policy
            label="验证码记录保留"
            value={`${status.policies.verificationRetentionDays} 天`}
          />
        </dl>
      </PageSection>
    </div>
  );
}

function Policy({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function PagePager({
  basePath,
  page,
  limit,
  total,
  query,
}: {
  basePath: string;
  page: number;
  limit: number;
  total: number;
  query: Record<string, string | undefined>;
}) {
  const pageCount = Math.max(1, Math.ceil(total / limit));
  if (pageCount <= 1) return null;
  const href = (target: number) => {
    const params = new URLSearchParams({ page: String(target) });
    for (const [key, value] of Object.entries(query))
      if (value) params.set(key, value);
    return `${basePath}?${params.toString()}`;
  };
  return (
    <nav className={styles.pager} aria-label="分页">
      {page > 1 ? (
        <Link href={href(page - 1)}>上一页</Link>
      ) : (
        <span>上一页</span>
      )}
      <strong>
        {page} / {pageCount}
      </strong>
      {page < pageCount ? (
        <Link href={href(page + 1)}>下一页</Link>
      ) : (
        <span>下一页</span>
      )}
    </nav>
  );
}

function formatClock(value: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(new Date(value));
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}
