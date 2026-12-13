import type { ComponentProps } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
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
// Vitest has no Next router. Keep real links and simulate same-tab navigation.
vi.mock("next/link", async (original) => {
  const { default: Link } = await original<typeof import("next/link")>();
  return {
    default: ({ onNavigate, ...props }: ComponentProps<typeof Link>) => (
      <Link
        {...props}
        onClick={
          onNavigate
            ? (event) => {
                event.preventDefault();
                onNavigate({ preventDefault: () => event.preventDefault() });
              }
            : props.onClick
        }
      />
    ),
  };
});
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

async function showPage(
  search: Record<string, string> = {},
  client = new QueryClient(),
) {
  return render(
    <QueryClientProvider client={client}>
      {await StatisticsPage({ params, searchParams: Promise.resolve(search) })}
    </QueryClientProvider>,
  );
}

it("preserves period and dashboard switches, opens a scoped metric and returns to analysis", async () => {
  clientGet.mockResolvedValue({
    data: {
      items: [{ id: "r1", title: "订单甲", value: "1234.56" }],
      hasMore: false,
      nextCursor: null,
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
    "/workspace/northwind/objects/orders/r1?returnTo=%2Fworkspace%2Fnorthwind%2Fstatistics%3FdashboardCode%3Dsales%26compare%3D1%26from%3D2026-08-01T00%253A00%253A00.000Z%26to%3D2026-09-01T00%253A00%253A00.000Z",
  );
  expect(screen.getByText("本期合同额合计")).toBeVisible();
  expect(
    screen.getByText("2026/08/01 至 2026/09/01 · Asia/Shanghai"),
  ).toBeVisible();
  expect(screen.getByText(/共 1 条记录.*最近更新/)).toBeVisible();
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

it("opens only the selected distribution group and restores it after visiting a record", async () => {
  const group = {
    ...metric,
    id: "stage",
    title: "订单阶段",
    type: "STATUS_DISTRIBUTION",
    data: {
      display: "FUNNEL",
      items: [
        { optionKey: "won", label: "已成交", color: "GREEN", value: 10 },
        { optionKey: "other", label: "其他", color: "GRAY", value: 0 },
      ],
    },
  };
  get.mockResolvedValue({ data: { ...data, widgets: [group] } });
  clientGet.mockResolvedValue({
    data: {
      items: [{ id: "r1", title: "订单甲", value: "10" }],
      hasMore: false,
      nextCursor: null,
    },
  });
  const client = new QueryClient();
  const view = await showPage({}, client);
  expect(clientGet).not.toHaveBeenCalled();
  fireEvent.click(
    screen.getByRole("button", { name: /查看订单阶段中已成交的明细/ }),
  );
  const link = await screen.findByRole("link", { name: /订单甲/ });
  expect(clientGet).toHaveBeenCalledWith(
    expect.stringContaining("metric-records"),
    expect.objectContaining({
      params: expect.objectContaining({
        query: {
          widgetId: "stage",
          optionKey: "won",
          from: period.from,
          to: period.to,
          publicationId: "v1",
        },
      }),
    }),
  );
  fireEvent.click(link);
  view.unmount();
  await showPage({}, client);
  expect(await screen.findByText("订单阶段 · 已成交")).toBeVisible();
  expect(await screen.findByRole("link", { name: /订单甲/ })).toBeVisible();
  expect(clientGet).toHaveBeenCalledTimes(2);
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

it("pages fixed-scope results without changing the full metric or inventing a period", async () => {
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
      nextCursor: "next-page",
    },
  });
  await showPage();
  fireEvent.click(screen.getByRole("button", { name: "查看确认金额明细" }));
  expect(await screen.findByText(/本页 20 条.*最近更新/)).toBeVisible();
  expect(screen.getByRole("dialog")).toHaveTextContent(/合同额合计.*4,500/);
  expect(screen.getByRole("dialog")).not.toHaveTextContent(/本期|2026/);
  const drawer = within(screen.getByRole("dialog"));
  expect(drawer.getByRole("button", { name: "上一页" })).toBeDisabled();
  clientGet.mockResolvedValueOnce({
    data: {
      items: [{ id: "last", title: "尾页订单", value: "2500" }],
      hasMore: false,
      nextCursor: null,
    },
  });
  const next = drawer.getByRole("button", { name: "下一页" });
  next.focus();
  fireEvent.click(next);
  expect(await drawer.findByRole("link", { name: /尾页订单/ })).toBeVisible();
  expect(drawer.getByRole("status")).toHaveFocus();
  expect(clientGet).toHaveBeenLastCalledWith(
    expect.stringContaining("metric-records"),
    expect.objectContaining({
      params: expect.objectContaining({
        query: {
          from: period.from,
          to: period.to,
          widgetId: "orders",
          publicationId: "v1",
          cursor: "next-page",
        },
      }),
    }),
  );
  expect(drawer.queryByRole("link", { name: /订单0/ })).toBeNull();
  expect(drawer.getByText("第 2 页")).toBeVisible();
  expect(drawer.getByRole("button", { name: "下一页" })).toBeDisabled();
  expect(screen.getByRole("dialog")).toHaveTextContent(/合同额合计.*4,500/);
  const previous = drawer.getByRole("button", { name: "上一页" });
  previous.focus();
  fireEvent.click(previous);
  expect(await drawer.findByRole("link", { name: /订单0/ })).toBeVisible();
  expect(drawer.getByRole("status")).toHaveFocus();
  expect(clientGet).toHaveBeenCalledTimes(3);
  expect(clientGet.mock.calls[2][1].params.query).toEqual(
    clientGet.mock.calls[0][1].params.query,
  );
});

async function openSecondPage(client = new QueryClient()) {
  clientGet.mockResolvedValueOnce({
    data: {
      items: [{ id: "first", title: "前页记录", value: "20" }],
      hasMore: true,
      nextCursor: "next-page",
    },
  });
  const page = await showPage({}, client);
  fireEvent.click(screen.getByRole("button", { name: "查看确认金额明细" }));
  const next = await screen.findByRole("button", { name: "下一页" });
  next.focus();
  fireEvent.click(next);
  return page;
}

it("returns to the inspected page once and refetches it even if its records were transferred", async () => {
  const client = new QueryClient();
  clientGet.mockResolvedValue({
    data: {
      items: [{ id: "second", title: "待交接订单", value: "100" }],
      hasMore: false,
      nextCursor: null,
    },
  });
  const page = await openSecondPage(client);
  const row = await screen.findByRole("link", { name: /待交接订单/ });
  expect(row.getAttribute("href")).not.toContain("next-page");
  fireEvent.click(row);
  page.unmount();
  clientGet.mockResolvedValue({
    data: { items: [], hasMore: false, nextCursor: null },
  });
  const returned = await showPage({}, client);
  expect(await screen.findByText(/本页暂无可见记录/)).toBeVisible();
  expect(screen.getByText("第 2 页")).toBeVisible();
  expect(clientGet.mock.calls[2][1].params.query.cursor).toBe("next-page");
  expect(screen.queryByText("待交接订单")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "上一页" }));
  expect(await screen.findByText(/当前没有符合/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "下一页" })).toBeNull();
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button"));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "查看确认金额明细" }),
    ).toHaveFocus(),
  );
  returned.unmount();
  await showPage({}, client);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("removes earlier results if a later page is denied and identifies the request", async () => {
  clientGet.mockResolvedValue({
    error: {
      status: 404,
      code: "DASHBOARD_NOT_FOUND",
      requestId: "req_details",
      message: "已失效",
    },
    response: { status: 404 },
  });
  await openSecondPage();
  expect(await screen.findByText(/版本或访问权限已变更/)).toBeVisible();
  expect(screen.getByText(/req_details/)).toBeVisible();
  expect(screen.queryByText("前页记录")).toBeNull();
  expect(screen.getByRole("button", { name: "刷新页面" })).toHaveFocus();
});

it("does not take focus back from the drawer close button after a slow page", async () => {
  let finish!: () => void;
  clientGet.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({ data: { items: [], hasMore: false, nextCursor: null } });
      }),
  );
  await openSecondPage();
  // Only the close button is mounted while the new page loads.
  const close = within(screen.getByRole("dialog")).getByRole("button");
  close.focus();
  finish();
  expect(await screen.findByText(/本页暂无可见记录/)).toBeVisible();
  expect(close).toHaveFocus();
});

it("offers a fresh first page when a position expires", async () => {
  clientGet.mockResolvedValue({ response: { status: 400 } });
  await openSecondPage();
  const reset = await screen.findByRole("button", { name: "返回第一页" });
  expect(reset).toHaveFocus();
  clientGet.mockResolvedValue({
    data: { items: [], hasMore: false, nextCursor: null },
  });
  fireEvent.click(reset);
  expect(await screen.findByText(/当前没有符合/)).toBeVisible();
  expect(clientGet.mock.calls[2][1].params.query).not.toHaveProperty("cursor");
});
