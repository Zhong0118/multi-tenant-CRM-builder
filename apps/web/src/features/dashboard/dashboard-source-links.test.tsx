import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DashboardRenderer } from "./dashboard-renderer";
import type { DashboardRuntime } from "./dashboard-types";
import { WorkbenchSwitcher } from "./workbench-chrome";
vi.mock("@ant-design/charts", () => ({ Bar: () => null, Line: () => null }));
vi.mock("next/navigation", () => ({ usePathname: () => "/workspace/northwind/dashboards/sales", useSearchParams: () => new URLSearchParams("from=2026-10-01&to=2026-10-04") }));
describe("dashboard record source links", () => {
  it("returns a record-list detail to the exact named dashboard range", () => {
    render(<DashboardRenderer tenantCode="northwind" runtime={{ title: "销售", period: { from: "2026-10-01", to: "2026-10-04", timezone: "Asia/Shanghai" }, widgets: [{ id: "records", type: "RECORD_LIST", title: "订单", state: "READY", objectCode: "orders", width: "FULL", sortOrder: 1, data: { fields: [], items: [{ id: "r1", recordNo: "1", title: "订单 A", ownerMemberId: null, ownerName: null, updatedAt: "2026-10-04T00:00:00Z", values: {} }] } }] } as DashboardRuntime} />);
    expect(screen.getByRole("link", { name: "订单 A" })).toHaveAttribute("href", "/workspace/northwind/objects/orders/r1?returnTo=%2Fworkspace%2Fnorthwind%2Fdashboards%2Fsales%3Ffrom%3D2026-10-01%26to%3D2026-10-04");
  });
});

it("returns from analysis to the selected period even with one dashboard, without forwarding comparison mode", () => {
  const period = {
    from: "2026-08-24T05:12:34.567Z",
    to: "2026-08-31T05:12:34.567Z",
    timezone: "Asia/Shanghai",
  };
  render(
    <WorkbenchSwitcher
      tenantCode="northwind"
      currentCode="sales"
      dashboards={[
        {
          id: "dashboard-sales",
          code: "sales",
          name: "销售工作台",
          status: "ACTIVE",
          audience: "ALL",
          sortOrder: 0,
          hasPublishedVersion: true,
          isDefaultAdmin: true,
          isDefaultEmployee: true,
        },
      ]}
      statistics={{ period, compare: true }}
    />,
  );
  const range = new URLSearchParams({ from: period.from, to: period.to });
  expect(screen.getByRole("link", { name: "返回工作台" })).toHaveAttribute(
    "href",
    `/workspace/northwind/dashboards/sales?${range}`,
  );
  expect(screen.queryByRole("link", { name: "销售工作台" })).toBeNull();
});

it("explains an archived widget while rendering other live results", () => {
  render(<DashboardRenderer tenantCode="northwind" runtime={{ title: "销售", period: { from: "2026-10-01", to: "2026-10-20", timezone: "Asia/Shanghai" }, widgets: [
    { id: "archived", type: "METRIC", title: "停用客户", state: "UNAVAILABLE", reason: "OBJECT_ARCHIVED", objectCode: "customers", width: "HALF", sortOrder: 0 },
    { id: "live", type: "METRIC", title: "现有订单", state: "READY", objectCode: "orders", width: "HALF", sortOrder: 1, data: { value: 7 } },
  ] } as DashboardRuntime} />);
  expect(screen.getByText("引用的业务表已停用，恢复后可继续查看。")).toBeInTheDocument();
  expect(screen.getByText("7")).toBeInTheDocument();
});
