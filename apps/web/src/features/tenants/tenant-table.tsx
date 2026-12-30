"use client";

import { formatPercent } from "@/features/ai-governance/format";
import type { components } from "@crm/contracts";
import { Table } from "antd";
import type { ColumnsType } from "antd/es/table";
import Link from "next/link";
import { useRouter } from "next/navigation";

import {
  stackedCell,
  stackedTable,
} from "@/components/workbench/stacked-table";
import { StatusTag } from "@/components/workbench/status-tag";
import { DataPanel } from "@/components/workbench/surface";

import { maskPhone } from "./mask-phone";
import {
  tenantQuery,
  tenantsHref,
  type TenantFilters,
} from "./tenant-navigation";
import styles from "./tenants.module.css";
import { tenantConfigurationText, tenantNextStep } from "./tenant-next-step";
import { TenantStatusTag } from "./tenant-status";

type PlatformTenant = components["schemas"]["PlatformTenantResponseDto"];
export type PlatformTenantPage =
  components["schemas"]["PlatformTenantPageResponseDto"];

const columns: ColumnsType<PlatformTenant> = [
  {
    title: "公司管理员",
    width: 164,
    onCell: () => stackedCell({ label: "管理员" }),
    // A company that is already running has no pending invitation to show, and
    // "尚未邀请" beside a non-zero admin count contradicts itself. Say what is
    // actually true — no invitation row — as the company detail page does.
    render: (_, tenant) => (
      <span className={styles.configuration}>
        <span>
          {tenant.activeAdminCount > 0
            ? `${tenant.activeAdminCount} 位在职`
            : "暂无在职管理员"}
        </span>
        <small>
          {tenant.firstAdminInvitation?.targetPhone
            ? `首位邀请 ${maskPhone(tenant.firstAdminInvitation.targetPhone)}`
            : tenant.activeAdminCount > 0
              ? "无邀请记录"
              : "尚未邀请"}
        </small>
      </span>
    ),
  },
  {
    title: "业务配置",
    width: 124,
    onCell: () => stackedCell({ label: "配置" }),
    render: (_, tenant) => {
      const text = tenantConfigurationText(tenant);
      return (
        <span className={styles.configuration}>
          <span>{text.summary}</span>
          {text.provenance ? (
            <small title={text.provenance}>{text.provenance}</small>
          ) : null}
        </span>
      );
    },
  },
  {
    title: "下一步",
    onCell: () => stackedCell({ label: "下一步" }),
    render: (_, tenant) => (
      <span className={styles.nextStep}>{tenantNextStep(tenant)}</span>
    ),
  },
  {
    title: "创建时间",
    dataIndex: "createdAt",
    width: 104,
    onCell: () => stackedCell({ label: "创建" }),
    render: (value?: string) => formatDate(value),
  },
];

export function TenantTable({
  data,
  navigate,
  filters = {},
}: {
  data: PlatformTenantPage;
  navigate?: (path: string) => void;
  filters?: TenantFilters;
}) {
  const router = useRouter();
  const query = tenantQuery(filters, data.page);
  const detailHref = (id: string) => `/platform/tenants/${id}${query}`;
  return (
    <DataPanel ariaLabel="公司列表" className={styles.tenantTable}>
      <Table
        className={stackedTable}
        rowKey="id"
        columns={[
          {
            title: "公司",
            dataIndex: "name",
            width: 144,
            onCell: () => stackedCell({ place: "start" }),
            render: (name: string, tenant) => (
              <span className={styles.tenantName}>
                <Link
                  href={detailHref(tenant.id)}
                  className={styles.tenantLink}
                  onClick={(event) => event.stopPropagation()}
                >
                  {name}
                </Link>
                <code>{tenant.code}</code>
              </span>
            ),
          },
          {
            title: "状态",
            dataIndex: "status",
            width: 76,
            onCell: () => stackedCell({ place: "end" }),
            render: (status: PlatformTenant["status"]) => (
              <TenantStatusTag status={status} />
            ),
          },
          {
            title: "AI 套餐 · 本月用量",
            key: "ai",
            width: 158,
            onCell: () => stackedCell({ label: "AI" }),
            sorter: true,
            sortOrder:
              filters.aiOrder === "asc"
                ? "ascend"
                : filters.aiOrder === "desc"
                  ? "descend"
                  : null,
            render: (_, tenant) => (
              <span className={styles.configuration}>
                <span>{tenant.aiPlanName ?? "未开通"}</span>
                {tenant.aiPercent != null && (
                  <small>
                    <StatusTag
                      tone={
                        tenant.aiPercent >= 100
                          ? "danger"
                          : tenant.aiPercent >= 80
                            ? "warning"
                            : "neutral"
                      }
                    >
                      {formatPercent(tenant.aiPercent)}
                    </StatusTag>
                  </small>
                )}
              </span>
            ),
          },
          ...columns,
        ]}
        onChange={(_pagination, _filters, sorter, extra) => {
          if (extra.action !== "sort" || Array.isArray(sorter)) return;
          const aiOrder = sorter.order
            ? sorter.order === "ascend"
              ? "asc"
              : "desc"
            : undefined;
          (navigate ?? router.push)(tenantsHref({ ...filters, aiOrder }));
        }}
        dataSource={data.items}
        pagination={{
          current: data.page,
          pageSize: data.limit,
          total: data.total,
          showSizeChanger: false,
          hideOnSinglePage: true,
          showTotal: (total) => `共 ${total} 家公司`,
          onChange: (page) =>
            (navigate ?? router.push)(tenantsHref(filters, page)),
        }}
        onRow={(tenant) => ({
          onClick: () => (navigate ?? router.push)(detailHref(tenant.id)),
        })}
      />
    </DataPanel>
  );
}

function formatDate(value?: string): string {
  if (!value) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}
