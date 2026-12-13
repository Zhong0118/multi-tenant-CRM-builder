import { Button } from "antd";
import Link from "next/link";

import { PageToolbar } from "@/components/layout/page";
import { PageHeader } from "@/components/layout/page-header";
import { StatePanel } from "@/components/workbench/state-panel";
import {
  tenantListState,
  tenantsHref,
  type TenantListParams,
} from "@/features/tenants/tenant-navigation";
import {
  TenantSearch,
  TenantSummaryWarning,
} from "@/features/tenants/tenant-search";
import { TenantTable } from "@/features/tenants/tenant-table";
import styles from "@/features/tenants/tenants.module.css";
import { toApiError } from "@/lib/api/api-error";
import { createServerApiClient } from "@/lib/api/server-client";

export interface TenantsPageProps {
  searchParams: Promise<TenantListParams>;
}

export default async function TenantsPage({ searchParams }: TenantsPageProps) {
  const { page, filters } = tenantListState(await searchParams);
  const { status, search, aiOrder } = filters;
  const client = await createServerApiClient();
  const [result, summaryResult] = await Promise.all([
    client.GET("/api/v1/platform/tenants", {
      params: { query: { page, limit: 20, ...filters } },
    }),
    // The summary covers all companies and cannot be scoped to a keyword.
    search ? null : client.GET("/api/v1/platform/tenants/summary"),
  ]);
  const { data, error, response } = result;
  if (!data) {
    const apiError = toApiError(error, response.status);
    throw Object.assign(new Error(apiError.message), apiError);
  }
  const summary = summaryResult?.data;
  const lastPage = Math.ceil(data.total / data.limit);

  const extra = (
    <Link href="/platform/tenants/new">
      <Button type="primary">新增公司</Button>
    </Link>
  );

  return (
    <div className={styles.page}>
      <PageHeader
        title="公司管理"
        count={search ? data.total : undefined}
        description="统一管理公司工作空间的开通状态与首位管理员"
        extra={extra}
      />
      <PageToolbar
        start={
          <nav aria-label="按状态查看" className={styles.summary}>
            {(
              [
                ["全部", undefined, summary?.total],
                ["草稿", "DRAFT", summary?.draft],
                ["运行中", "ACTIVE", summary?.active],
                ["已暂停", "SUSPENDED", summary?.suspended],
                ["已关闭", "CLOSED", summary?.closed],
              ] as const
            ).map(([label, value, count]) => (
              <Link
                key={label}
                aria-current={status === value ? "page" : undefined}
                href={tenantsHref({ status: value, search, aiOrder })}
              >
                {label}
                {count !== undefined ? <strong>{count}</strong> : null}
              </Link>
            ))}
          </nav>
        }
        end={
          <TenantSearch
            search={search}
            status={status}
            aiOrder={aiOrder}
            clearHref={tenantsHref({ status, aiOrder })}
          />
        }
      />
      {summaryResult && !summary ? <TenantSummaryWarning /> : null}
      {data.items.length > 0 ? (
        <TenantTable data={data} filters={filters} />
      ) : lastPage > 0 && page > lastPage ? (
        <StatePanel
          title="这一页没有公司"
          description={`当前条件下共有 ${data.total} 家公司，列表已更新。`}
          action={
            <Link href={tenantsHref(filters, lastPage)}>
              返回第 {lastPage} 页
            </Link>
          }
        />
      ) : (
        <StatePanel
          title={
            search
              ? `没有名称或代码包含「${search}」的公司`
              : status
                ? "没有这个状态的公司"
                : "尚未开通公司"
          }
          description={
            status || search
              ? "换一个关键词，或切换到「全部」查看。"
              : "创建第一家公司草稿，并邀请首位公司管理员。"
          }
          action={
            status || search ? (
              <Link href={tenantsHref({ aiOrder })}>查看全部公司</Link>
            ) : (
              extra
            )
          }
        />
      )}
    </div>
  );
}
