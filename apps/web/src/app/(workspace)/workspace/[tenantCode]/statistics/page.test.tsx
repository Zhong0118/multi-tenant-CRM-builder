import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import StatisticsPage from "./page";

const { get, clientGet, requireWorkspace } = vi.hoisted(() => ({
  get: vi.fn(),
  clientGet: vi.fn(),
  requireWorkspace: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@ant-design/charts", () => ({ Line: () => null }));
vi.mock("@/lib/api/server-client", () => ({
  createServerApiClient: async () => ({ GET: get }),
}));
vi.mock("@/lib/api/browser-client", () => ({
  browserApiClient: { GET: clientGet },
}));
vi.mock("@/lib/auth/require-workspace", () => ({ requireWorkspace }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  unstable_rethrow: vi.fn(),
  usePathname: () => "/workspace/northwind/statistics",
  useSearchParams: () => new URLSearchParams("dashboardCode=sales&compare=1"),
}));

const params = Promise.resolve({ tenantCode: "northwind" });
const period = {
  from: "2026-08-01T00:00:00.000Z",
  to: "2026-09-01T00:00:00.000Z",
  timezone: "Asia/Shanghai",
};
const metric = {
  id: "orders",
  title: "确认金额",
  description: "按签约日归属，剔除已取消订单",
  type: "METRIC",
  state: "READY",
  width: "QUARTER",
  sortOrder: 0,
  objectCode: "orders",
  source: {
    objectName: "订单",
    periodFields: ["签约日期"],
    valueLabel: "合同额",
    money: true,
    filterCount: 2,
    aggregation: "SUM",
  },
  data: { value: 1234.56, previous: 0 },
};
const data = {
  title: "业绩",
  role: "EMPLOYEE",
  state: "READY",
  period,
  dashboardCode: "sales",
  publication: {
    id: "v1",
    number: 1,
    sourceDraftVersion: 1,
    publishedAt: period.from,
  },
  dashboards: ["sales", "team"].map((code) => ({
    id: code,
    code,
    name: code,
    status: "ACTIVE",
    audience: "ALL",
    hasPublishedVersion: true,
    isDefaultAdmin: false,
    isDefaultEmployee: false,
    sortOrder: 0,
  })),
  widgets: [metric],
};

beforeEach(() => {
  vi.resetAllMocks();
  requireWorkspace.mockResolvedValue({ role: "EMPLOYEE", tenantName: "演示" });
  get.mockResolvedValue({ data });
});

async function showPage(search: Record<string, string> = {}) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      {await StatisticsPage({ params, searchParams: Promise.resolve(search) })}
    </QueryClientProvider>,
  );
}

it("preserves period and dashboard switches, opens a scoped metric and returns to analysis", async () => {
  clientGet.mockResolvedValue({
    data: {
      items: [{ id: "r1", title: "订单甲", value: "1234.56" }],
      hasMore: false,
    },
  });
  await showPage({ dashboardCode: "sales", compare: "1" });
  expect(get).toHaveBeenCalledWith(
    "/api/v1/workspaces/{tenantCode}/dashboards/{dashboardCode}/overview",
    {
      params: {
        path: { tenantCode: "northwind", dashboardCode: "sales" },
        query: { compare: "previous" },
      },
    },
  );
  expect(screen.queryByRole("link", { name: "配置工作台" })).toBeNull();
  expect(
    screen.getByRole("link", { name: "近 7 天" }).getAttribute("href"),
  ).toContain("dashboardCode=sales&compare=1&from=");
  expect(
    screen.getByRole("link", { name: "team" }).getAttribute("href"),
  ).toContain("dashboardCode=team&from=2026-08-01");
  const measure = screen.getByText("合同额合计 · 按签约日期统计");
  const explanation = screen.getByText("按签约日归属，剔除已取消订单");
  expect(measure).toBeVisible();
  expect(explanation).not.toBeVisible();
  fireEvent.click(measure);
  expect(explanation).toBeVisible();
  expect(screen.getByText("来源 · 订单 · 2 个条件")).toBeVisible();
  expect(screen.getByText(/增加 .*1,234.56/)).toBeInTheDocument();
  expect(clientGet).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "查看确认金额明细" }));
  expect(await screen.findByRole("link", { name: /订单甲/ })).toHaveAttribute(
    "href",
    "/workspace/northwind/objects/orders/r1?returnTo=%2Fworkspace%2Fnorthwind%2Fstatistics%3FdashboardCode%3Dsales%26compare%3D1",
  );
  expect(screen.getByText("本期合同额合计")).toBeVisible();
  expect(
    screen.getByText("2026/08/01 至 2026/09/01 · Asia/Shanghai"),
  ).toBeVisible();
  expect(screen.getByText(/共 1 条记录.*最多显示 20 条/)).toBeVisible();
  expect(clientGet).toHaveBeenCalledWith(
    "/api/v1/workspaces/{tenantCode}/dashboards/{dashboardCode}/metric-records",
    expect.objectContaining({
      params: {
        path: { tenantCode: "northwind", dashboardCode: "sales" },
        query: {
          from: period.from,
          to: period.to,
          widgetId: "orders",
          publicationId: "v1",
        },
      },
    }),
  );
});

it("offers administrators configuration but no period comparison for fixed-scope metrics", async () => {
  requireWorkspace.mockResolvedValue({ role: "TENANT_ADMIN" });
  get.mockResolvedValue({
    data: {
      ...data,
      widgets: [
        {
          ...metric,
          data: { value: 0 },
          source: { ...metric.source, periodFields: [] },
        },
      ],
    },
  });
  await showPage();
  expect(screen.getByRole("link", { name: "配置工作台" })).toHaveAttribute(
    "href",
    "/workspace/northwind/settings/dashboards/sales",
  );
  expect(screen.getByText(/不随时段变化/)).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "对比上期" })).toBeNull();
});

it("does not imply an administrator action on an empty employee dashboard", async () => {
  get.mockResolvedValue({
    data: { ...data, state: "UNCONFIGURED", widgets: [] },
  });
  await showPage();
  expect(screen.getByText("当前没有可查看的分析组件")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "配置工作台" })).toBeNull();
});

it("keeps the full metric separate from a capped sample and does not claim a period for fixed metrics", async () => {
  get.mockResolvedValue({
    data: {
      ...data,
      widgets: [
        {
          ...metric,
          data: { value: 4500 },
          source: { ...metric.source, periodFields: [] },
        },
      ],
    },
  });
  clientGet.mockResolvedValue({
    data: {
      items: Array.from({ length: 20 }, (_, i) => ({
        id: String(i),
        title: `订单${i}`,
        value: "100",
      })),
      hasMore: true,
    },
  });
  await showPage();
  fireEvent.click(screen.getByRole("button", { name: "查看确认金额明细" }));
  expect(await screen.findByText("仅显示最近更新的 20 条记录")).toBeVisible();
  expect(screen.getByRole("dialog")).toHaveTextContent(/合同额合计.*4,500/);
  expect(screen.getByRole("dialog")).not.toHaveTextContent(/本期|2026/);
});
