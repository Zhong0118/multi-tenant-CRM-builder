import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  DashboardRuntime,
  DashboardRuntimeResult,
} from "@/features/dashboard/dashboard-types";

import { WorkspaceHomeView } from "./workspace-home-view";

const refresh = vi.hoisted(() => vi.fn());
const location = vi.hoisted(() => ({ path: "/workspace/northwind", search: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => location.path,
  useSearchParams: () => new URLSearchParams(location.search),
  useRouter: () => ({ refresh }),
}));

vi.mock("@ant-design/charts", () => ({
  Bar: () => <div data-testid="distribution-chart" />,
  Line: () => <div data-testid="trend-chart" />,
}));

vi.mock("@/features/dashboard/team-attention", () => ({
  TeamAttention: ({ tenantCode }: { tenantCode: string }) => (
    <section data-testid="team-attention">team:{tenantCode}</section>
  ),
}));

vi.mock("@/features/follow-ups/follow-up-workbench", () => ({
  PersonalFollowUpWorkbench: ({ tenantCode }: { tenantCode: string }) => (
    <section data-testid="personal-follow-up-workbench">
      follow-ups:{tenantCode}
    </section>
  ),
}));

const objects = [
  {
    code: "orders",
    name: "订单",
    icon: null,
    sortOrder: 10,
    canCreate: true,
    canRead: true,
    canUpdate: true,
  },
];

beforeEach(() => {
  location.path = "/workspace/northwind";
  location.search = "";
  sessionStorage.clear();
});

describe("WorkspaceHomeView", () => {
  it("shows only the included calendar days when the range ends at company midnight", () => {
    render(<WorkspaceHomeView tenantCode="northwind" tenantName="百杰" userName="张三"
      role="TENANT_ADMIN" businessObjects={objects} overview={{ ...readyOverview,
        period: { from: "2026-11-01T16:00:00.000Z", to: "2026-11-02T16:00:00.000Z", timezone: "Asia/Shanghai" },
      }} />);
    expect(screen.getByRole("navigation", { name: "工作台统计时段" })).toHaveTextContent("11月2日 至 11月2日");
  });
  it.each(["READY", "UNCONFIGURED", "FAILURE"] as const)("returns DOM focus once to the %s source heading, including a named dashboard", (state) => {
    location.path = "/workspace/northwind/dashboards/sales";
    location.search = "from=2026-10-01&to=2026-10-04";
    sessionStorage.setItem("crm:source-return-focus", "/workspace/northwind/dashboards/sales?from=2026-10-01&to=2026-10-04");
    const status = state === "FAILURE" ? { overviewFailure: { requestId: "req_focus" } } : { overview: state === "READY" ? readyOverview : emptyOverview("TENANT_ADMIN") };
    const view = render(<WorkspaceHomeView tenantCode="northwind" tenantName="百杰" userName="张三" role="TENANT_ADMIN" businessObjects={objects} {...status} />);
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).toHaveFocus();
    expect(heading).toHaveAttribute("tabindex", "-1");
    expect(sessionStorage.getItem("crm:source-return-focus")).toBeNull();
    screen.getByRole("link", { name: /^订单$/ }).focus();
    view.rerender(<WorkspaceHomeView tenantCode="northwind" tenantName="百杰" userName="张三" role="TENANT_ADMIN" businessObjects={objects} {...status} />);
    expect(screen.getByRole("link", { name: /^订单$/ })).toHaveFocus();
    location.path = "/workspace/northwind";
    location.search = "";
  });
  it.each([
    "/workspace/other", "/workspace/northwind/settings", "/workspace/northwind?from=2026-10-02",
    "/workspace/northwind?extra=1", "https://evil.example/workspace/northwind",
  ])("does not steal DOM focus for invalid or nonmatching marker %s", (marker) => {
    location.path = "/workspace/northwind";
    location.search = "";
    sessionStorage.setItem("crm:source-return-focus", marker);
    const control = document.createElement("button");
    document.body.append(control);
    control.focus();
    render(<WorkspaceHomeView tenantCode="northwind" tenantName="百杰" userName="张三" role="TENANT_ADMIN" businessObjects={objects} overview={readyOverview} />);
    expect(control).toHaveFocus();
    control.remove();
    sessionStorage.clear();
  });

  it("renders normally when user storage access is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementationOnce(() => { throw new Error("blocked"); });
    render(<WorkspaceHomeView tenantCode="northwind" tenantName="百杰" userName="张三" role="TENANT_ADMIN" businessObjects={objects} overview={readyOverview} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("八月运营概览");
  });

  it("puts personal tasks before trend dates without changing published widgets or publication", () => {
    const { container } = render(
      <WorkspaceHomeView
        tenantCode="northwind"
        tenantName="百杰"
        userName="李明"
        role="EMPLOYEE"
        businessObjects={objects}
        overview={{
          ...readyOverview,
          role: "EMPLOYEE",
          publication: {
            id: "publication-7",
            sourceDraftVersion: 3,
            number: 7,
            // Noon UTC keeps the formatted day the same across time zones.
            publishedAt: "2026-08-01T12:00:00.000Z",
          },
        }}
      />,
    );
    const tasks = screen.getByTestId("personal-follow-up-workbench");
    const dates = screen.getByRole("navigation", { name: "工作台统计时段" });
    expect(
      tasks.compareDocumentPosition(dates) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(dates).toHaveTextContent("工作台于 8月1日发布");
    expect(dates).not.toHaveTextContent("#7");
    expect(
      [...container.querySelectorAll("[data-widget-id]")].map((widget) =>
        widget.getAttribute("data-widget-id"),
      ),
    ).toEqual([
      "total",
      "status",
      "trend",
      "leaderboard",
      "records",
      "unavailable",
    ]);
  });

  it("retries only the overview route while personal tasks and authorized business actions remain mounted", () => {
    const { rerender } = render(
      <WorkspaceHomeView
        tenantCode="northwind"
        tenantName="百杰"
        userName="李明"
        role="EMPLOYEE"
        businessObjects={objects}
        overviewFailure={{ requestId: "req_dashboard" }}
      />,
    );
    const tasks = screen.getByTestId("personal-follow-up-workbench");
    fireEvent.click(screen.getByRole("button", { name: "重试工作台概览" }));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("personal-follow-up-workbench")).toBe(tasks);
    expect(screen.getByText(/req_dashboard/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "新建订单" })).toBeInTheDocument();
    expect(
      screen.queryByRole("navigation", { name: "工作台统计时段" }),
    ).not.toBeInTheDocument();
    rerender(
      <WorkspaceHomeView
        tenantCode="northwind"
        tenantName="百杰"
        userName="李明"
        role="EMPLOYEE"
        businessObjects={objects}
        overview={emptyOverview("EMPLOYEE")}
      />,
    );
    expect(screen.getByTestId("personal-follow-up-workbench")).toBe(tasks);
    expect(screen.getByText("工作台尚未启用")).toBeInTheDocument();
  });

  it("renders published widgets in their saved order and widths", () => {
    const { container } = render(
      <WorkspaceHomeView
        tenantCode="northwind"
        tenantName="百杰"
        userName="张三"
        role="TENANT_ADMIN"
        businessObjects={objects}
        overview={readyOverview}
      />,
    );

    expect(
      screen.getByRole("heading", { name: "八月运营概览" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "订单总数" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "处理状态" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("当前范围仅有一个时间点，积累更多数据后显示趋势。"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "负责人排行" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "北区订单" })).toHaveAttribute(
      "href",
      "/workspace/northwind/objects/orders/record-1?returnTo=%2Fworkspace%2Fnorthwind",
    );

    const analysis = new URL((screen.getByRole("link", {name:"数据分析"}) as HTMLAnchorElement).href);
    expect(analysis.pathname).toBe("/workspace/northwind/statistics");
    expect(analysis.searchParams.get("from")).toBe(readyOverview.period.from);
    expect(analysis.searchParams.get("to")).toBe(readyOverview.period.to);
    // Published widgets keep the configurator's order and widths.
    const widgets = container.querySelectorAll("[data-dashboard-widget]");
    expect(
      [...widgets].map(
        (widget) =>
          `${widget.getAttribute("data-widget-id")}:${widget.getAttribute("data-width")}`,
      ),
    ).toEqual([
      "total:QUARTER",
      "status:HALF",
      "trend:HALF",
      "leaderboard:HALF",
      "records:FULL",
      "unavailable:QUARTER",
    ]);
    expect(container.querySelector("[data-dashboard-band]")).toBeNull();
  });

  it("keeps ready siblings visible when one published widget is unavailable", () => {
    render(
      <WorkspaceHomeView
        tenantCode="northwind"
        tenantName="百杰"
        userName="张三"
        role="TENANT_ADMIN"
        businessObjects={objects}
        overview={readyOverview}
      />,
    );

    expect(
      screen.getByRole("heading", { name: "负责人排行" }),
    ).toBeInTheDocument();
    expect(screen.getByText("此组件暂时无法显示")).toBeInTheDocument();
    expect(
      screen.getByText("查询暂时不可用，请稍后重试。"),
    ).toBeInTheDocument();
  });

  it("renders each ready widget's empty result without inventing values", () => {
    render(
      <WorkspaceHomeView
        tenantCode="northwind"
        tenantName="百杰"
        userName="张三"
        role="TENANT_ADMIN"
        businessObjects={objects}
        overview={emptyWidgetOverview}
      />,
    );

    expect(screen.getByRole("heading", { name: "空指标" })).toBeInTheDocument();
    expect(screen.getByText("—")).toBeInTheDocument();
    expect(screen.getAllByText("当前范围没有数据")).toHaveLength(4);
  });

  it("renders funnel and donut distributions as distinct accessible displays", () => {
    render(
      <WorkspaceHomeView
        tenantCode="northwind"
        tenantName="百杰"
        userName="张三"
        role="TENANT_ADMIN"
        businessObjects={objects}
        overview={distributionOverview}
      />,
    );

    expect(screen.getByRole("list", { name: "阶段漏斗" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "阶段环图" })).toBeInTheDocument();
    expect(screen.getByText("未知颜色").previousElementSibling).toHaveStyle({
      backgroundColor: "rgb(124, 137, 146)",
    });
  });

  it("renders zero and negative distribution values without presenting them as positive shares", () => {
    const { container } = render(
      <WorkspaceHomeView
        tenantCode="northwind"
        tenantName="百杰"
        userName="张三"
        role="TENANT_ADMIN"
        businessObjects={objects}
        overview={signedDistributionOverview}
      />,
    );

    expect(screen.getAllByText("零值")).toHaveLength(2);
    expect(screen.getAllByText("-4")).toHaveLength(3);
    expect(
      container.querySelector(
        '[data-distribution-mark][data-direction="zero"]',
      ),
    ).toHaveStyle({ width: "0%" });
    expect(
      container.querySelector('[data-funnel-stage][data-direction="zero"]'),
    ).toHaveStyle({ width: "0%" });
    expect(screen.getByLabelText("负向阶段：-4，负值")).toBeInTheDocument();
    expect(
      screen.getByText("存在负值，无法按整体比例展示。"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("img", { name: "含负值环图" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("img", { name: "全零环图" })).toBeInTheDocument();
    expect(
      screen.getByRole("list", { name: "全零环图数值" }),
    ).toHaveTextContent("零值0");
  });

  it("provides a textual trend-data equivalent alongside the concise chart", () => {
    render(
      <WorkspaceHomeView
        tenantCode="northwind"
        tenantName="百杰"
        userName="张三"
        role="TENANT_ADMIN"
        businessObjects={objects}
        overview={{
          ...readyOverview,
          widgets: readyOverview.widgets.map((widget) =>
            widget.type === "TREND" && widget.state === "READY"
              ? {
                  ...widget,
                  data: {
                    items: [
                      { date: "2026-08-20", value: 2 },
                      { date: "2026-08-21", value: 3 },
                    ],
                  },
                }
              : widget,
          ),
        }}
      />,
    );

    expect(screen.getByTestId("trend-chart")).toBeInTheDocument();
    const dataTable = screen.getByRole("table", { name: "每日订单数据" });
    expect(
      within(dataTable).getByRole("cell", { name: "2026-08-20" }),
    ).toBeInTheDocument();
    expect(
      within(dataTable).getByRole("cell", { name: "2" }),
    ).toBeInTheDocument();
  });

  it("offers administrators configuration while employees see not-enabled guidance", () => {
    const { rerender } = render(
      <WorkspaceHomeView
        tenantCode="northwind"
        tenantName="百杰"
        userName="张三"
        role="TENANT_ADMIN"
        businessObjects={objects}
        overview={emptyOverview("TENANT_ADMIN")}
      />,
    );

    expect(screen.getByRole("link", { name: "配置工作台" })).toHaveAttribute(
      "href",
      "/workspace/northwind/settings/dashboards/home",
    );
    expect(screen.getByTestId("team-attention")).toBeInTheDocument();
    expect(
      screen.queryByTestId("personal-follow-up-workbench"),
    ).not.toBeInTheDocument();

    rerender(
      <WorkspaceHomeView
        tenantCode="northwind"
        tenantName="百杰"
        userName="李明"
        role="EMPLOYEE"
        businessObjects={objects}
        overview={emptyOverview("EMPLOYEE")}
      />,
    );

    expect(screen.getByText("工作台尚未启用")).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "配置工作台" }),
    ).not.toBeInTheDocument();
    // Personal execution data must not depend on a published dashboard.
    expect(
      screen.getByTestId("personal-follow-up-workbench"),
    ).toHaveTextContent("follow-ups:northwind");
  });

  it("sends an administrator without published tables to create the first business table", () => {
    render(
      <WorkspaceHomeView
        tenantCode="northwind"
        tenantName="百杰"
        userName="张三"
        role="TENANT_ADMIN"
        businessObjects={[]}
        overview={emptyOverview("TENANT_ADMIN")}
      />,
    );

    expect(screen.getByText("还没有已发布的业务表")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "查看业务表草稿" })).toHaveAttribute(
      "href", "/workspace/northwind/settings/objects",
    );
    expect(
      screen.getByRole("link", { name: "创建第一张业务表" }),
    ).toHaveAttribute("href", "/workspace/northwind/settings/objects/new");
    expect(screen.getByRole("link", { name: "用 AI 描述生成" })).toHaveAttribute(
      "href", "/workspace/northwind/settings/objects/ai-builder",
    );
    expect(
      screen.queryByRole("link", { name: "配置工作台" }),
    ).not.toBeInTheDocument();
  });

  it("points administrators at the selected dashboard instead of a hardcoded home", () => {
    render(
      <WorkspaceHomeView
        tenantCode="northwind"
        tenantName="百杰"
        userName="张三"
        role="TENANT_ADMIN"
        businessObjects={objects}
        overview={{ ...readyOverview, dashboardCode: "sales" }}
      />,
    );

    expect(screen.getByRole("link", { name: "配置工作台" })).toHaveAttribute(
      "href",
      "/workspace/northwind/settings/dashboards/sales",
    );
  });

  it.each([
    ["TENANT_ADMIN", "READY"],
    ["EMPLOYEE", "READY"],
    ["TENANT_ADMIN", "UNCONFIGURED"],
  ] as const)("preserves the period when %s switches from a %s dashboard", (role, state) => {
    const period = {
      from: "2026-08-24T05:12:34.567Z",
      to: "2026-08-31T05:12:34.567Z",
      timezone: "Asia/Shanghai",
    };
    render(
      <WorkspaceHomeView
        tenantCode="northwind"
        tenantName="百杰"
        userName="张三"
        role={role}
        businessObjects={objects}
        overview={{
          ...(state === "READY" ? readyOverview : emptyOverview(role)),
          role,
          period,
          dashboardCode: "sales",
          dashboards: [
            {
              id: "dashboard-home",
              code: "home",
              name: "管理工作台",
              status: "ACTIVE",
              audience: "ALL",
              sortOrder: 0,
              hasPublishedVersion: true,
              isDefaultAdmin: false,
              isDefaultEmployee: true,
            },
            {
              id: "dashboard-sales",
              code: "sales",
              name: "销售工作台",
              status: "ACTIVE",
              audience: "ALL",
              sortOrder: 10,
              hasPublishedVersion: state === "READY",
              isDefaultAdmin: true,
              isDefaultEmployee: false,
            },
          ],
        }}
      />,
    );

    const switcher = screen.getByRole("navigation", { name: "工作台" });
    const range = new URLSearchParams({ from: period.from, to: period.to });
    expect(
      within(switcher).getByRole("link", { name: "管理工作台" }),
    ).toHaveAttribute("href", `/workspace/northwind/dashboards/home?${range}`);
    expect(
      within(switcher).getByRole("link", { name: "销售工作台" }),
    ).toHaveAttribute("href", `/workspace/northwind/dashboards/sales?${range}`);
    expect(
      within(switcher).getByRole("link", { name: "销售工作台" }),
    ).toHaveAttribute("aria-current", "page");
    if (state === "READY") {
      expect(screen.getByRole("link", { name: "数据分析" })).toHaveAttribute(
        "href", `/workspace/northwind/statistics?dashboardCode=sales&${range}`,
      );
    }
  });

  it("lets employees create and open published objects they can use", () => {
    render(
      <WorkspaceHomeView
        tenantCode="northwind"
        tenantName="百杰"
        userName="李明"
        role="EMPLOYEE"
        businessObjects={[
          ...objects,
          {
            code: "notes",
            name: "备忘",
            icon: null,
            sortOrder: 20,
            canCreate: false,
            canRead: true,
            canUpdate: false,
          },
        ]}
        overview={{ ...readyOverview, role: "EMPLOYEE", dashboardCode: "home" }}
      />,
    );

    expect(screen.getByRole("link", { name: "新建订单" })).toHaveAttribute(
      "href",
      "/workspace/northwind/objects/orders/new",
    );
    expect(
      document.querySelectorAll(
        'a[href="/workspace/northwind/objects/orders"]',
      ),
    ).toHaveLength(1);
    expect(screen.getByRole("link", { name: "打开订单" })).toHaveAttribute(
      "href",
      "/workspace/northwind/objects/orders",
    );
    expect(
      screen.queryByRole("link", { name: "新建备忘" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "打开备忘" })).toHaveAttribute(
      "href",
      "/workspace/northwind/objects/notes",
    );
    expect(
      screen.queryByRole("link", { name: "配置工作台" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("数据只显示你当前有权查看的结果。"),
    ).toBeInTheDocument();
  });

  it("exposes a period control with distinct empty-state kinds", () => {
    const { rerender } = render(
      <WorkspaceHomeView
        tenantCode="northwind"
        tenantName="百杰"
        userName="张三"
        role="TENANT_ADMIN"
        businessObjects={objects}
        overview={{ ...readyOverview, dashboardCode: "home" }}
      />,
    );

    const period = screen.getByRole("navigation", { name: "工作台统计时段" });
    expect(period).toHaveTextContent("8月1日");
    expect(period).toHaveTextContent("8月31日");
    expect(screen.getByRole("link", { name: "本月" })).toHaveAttribute(
      "href",
      expect.stringContaining("from="),
    );

    rerender(
      <WorkspaceHomeView
        tenantCode="northwind"
        tenantName="百杰"
        userName="张三"
        role="TENANT_ADMIN"
        businessObjects={objects}
        overview={emptyWidgetOverview}
      />,
    );
    expect(screen.getAllByTestId("widget-empty-no-data")).toHaveLength(4);

    rerender(
      <WorkspaceHomeView
        tenantCode="northwind"
        tenantName="百杰"
        userName="李明"
        role="EMPLOYEE"
        businessObjects={objects}
        overview={{
          ...readyOverview,
          role: "EMPLOYEE",
          widgets: [
            {
              id: "hidden",
              type: "METRIC",
              title: "隐藏指标",
              objectCode: "orders",
              width: "QUARTER",
              sortOrder: 1,
              state: "UNAVAILABLE",
              reason: "FIELD_HIDDEN",
            },
          ],
        }}
      />,
    );
    expect(screen.getByTestId("widget-empty-no-permission")).toHaveTextContent(
      "没有权限查看",
    );
    expect(
      screen.getByText("当前权限不允许读取此组件所需的数据。"),
    ).toBeInTheDocument();
  });
});

const runtime = {
  title: "八月运营概览",
  period: {
    from: "2026-08-01T00:00:00.000Z",
    to: "2026-08-31T00:00:00.000Z",
    timezone: "Asia/Shanghai",
  },
  widgets: [
    {
      id: "total",
      type: "METRIC",
      title: "订单总数",
      objectCode: "orders",
      width: "QUARTER",
      sortOrder: 1,
      state: "READY",
      data: { value: 12, format: "NUMBER" },
    },
    {
      id: "status",
      type: "STATUS_DISTRIBUTION",
      title: "处理状态",
      objectCode: "orders",
      width: "HALF",
      sortOrder: 2,
      state: "READY",
      data: {
        display: "BAR",
        items: [
          { optionKey: "open", label: "待处理", color: "BLUE", value: 8 },
          { optionKey: "done", label: "已完成", color: "GREEN", value: 4 },
        ],
      },
    },
    {
      id: "trend",
      type: "TREND",
      title: "每日订单",
      objectCode: "orders",
      width: "HALF",
      sortOrder: 3,
      state: "READY",
      data: { items: [{ date: "2026-08-20", value: 2 }] },
    },
    {
      id: "leaderboard",
      type: "LEADERBOARD",
      title: "负责人排行",
      objectCode: "orders",
      width: "HALF",
      sortOrder: 4,
      state: "READY",
      data: {
        items: [{ memberId: "member-1", displayName: "王芳", value: 3 }],
      },
    },
    {
      id: "records",
      type: "RECORD_LIST",
      title: "近期订单",
      objectCode: "orders",
      width: "FULL",
      sortOrder: 5,
      state: "READY",
      data: {
        fields: [
          {
            fieldKey: "status",
            label: "处理状态",
            type: "SINGLE_SELECT",
            config: {
              options: [{ key: "open", label: "待处理", color: "BLUE" }],
            },
          },
        ],
        items: [
          {
            id: "record-1",
            recordNo: "ORD-001",
            title: "北区订单",
            ownerMemberId: "member-1",
            ownerName: "王芳",
            updatedAt: "2026-08-30T00:00:00.000Z",
            values: { status: "open" },
          },
        ],
      },
    },
    {
      id: "unavailable",
      type: "METRIC",
      title: "无法读取的指标",
      objectCode: "orders",
      width: "QUARTER",
      sortOrder: 6,
      state: "UNAVAILABLE",
      reason: "QUERY_FAILED",
    },
  ],
} satisfies DashboardRuntime;

const readyOverview = {
  ...runtime,
  state: "READY",
  role: "TENANT_ADMIN",
} satisfies DashboardRuntimeResult;

const emptyWidgetOverview = {
  ...readyOverview,
  widgets: [
    {
      id: "empty-metric",
      type: "METRIC",
      title: "空指标",
      objectCode: "orders",
      width: "QUARTER",
      sortOrder: 0,
      state: "READY",
      data: { value: null },
    },
    {
      id: "empty-distribution",
      type: "STATUS_DISTRIBUTION",
      title: "空分布",
      objectCode: "orders",
      width: "HALF",
      sortOrder: 1,
      state: "READY",
      data: { display: "BAR", items: [] },
    },
    {
      id: "empty-trend",
      type: "TREND",
      title: "空趋势",
      objectCode: "orders",
      width: "HALF",
      sortOrder: 2,
      state: "READY",
      data: { items: [] },
    },
    {
      id: "empty-leaderboard",
      type: "LEADERBOARD",
      title: "空排行",
      objectCode: "orders",
      width: "HALF",
      sortOrder: 3,
      state: "READY",
      data: { items: [] },
    },
    {
      id: "empty-record-list",
      type: "RECORD_LIST",
      title: "空记录",
      objectCode: "orders",
      width: "FULL",
      sortOrder: 4,
      state: "READY",
      data: { fields: [], items: [] },
    },
  ],
} satisfies DashboardRuntimeResult;

const distributionOverview = {
  ...readyOverview,
  widgets: [
    {
      id: "funnel",
      type: "STATUS_DISTRIBUTION",
      title: "阶段漏斗",
      objectCode: "orders",
      width: "HALF",
      sortOrder: 0,
      state: "READY",
      data: {
        display: "FUNNEL",
        items: [
          { optionKey: "open", label: "待处理", color: "BLUE", value: 8 },
          { optionKey: "done", label: "已完成", color: "GREEN", value: 4 },
        ],
      },
    },
    {
      id: "donut",
      type: "STATUS_DISTRIBUTION",
      title: "阶段环图",
      objectCode: "orders",
      width: "HALF",
      sortOrder: 1,
      state: "READY",
      data: {
        display: "DONUT",
        items: [
          {
            optionKey: "unknown",
            label: "未知颜色",
            color: "BRAND_BLUE",
            value: 3,
          },
          { optionKey: "done", label: "已完成", color: "GREEN", value: 1 },
        ],
      },
    },
  ],
} satisfies DashboardRuntimeResult;

const signedDistributionOverview = {
  ...readyOverview,
  widgets: [
    {
      id: "signed-bar",
      type: "STATUS_DISTRIBUTION",
      title: "带符号条形",
      objectCode: "orders",
      width: "HALF",
      sortOrder: 0,
      state: "READY",
      data: {
        display: "BAR",
        items: [
          { optionKey: "positive", label: "正值", color: "GREEN", value: 8 },
          { optionKey: "zero", label: "零值", color: "GRAY", value: 0 },
          { optionKey: "negative", label: "负值", color: "RED", value: -4 },
        ],
      },
    },
    {
      id: "signed-funnel",
      type: "STATUS_DISTRIBUTION",
      title: "带符号漏斗",
      objectCode: "orders",
      width: "HALF",
      sortOrder: 1,
      state: "READY",
      data: {
        display: "FUNNEL",
        items: [
          {
            optionKey: "positive",
            label: "正向阶段",
            color: "GREEN",
            value: 8,
          },
          { optionKey: "zero", label: "零值阶段", color: "GRAY", value: 0 },
          { optionKey: "negative", label: "负向阶段", color: "RED", value: -4 },
        ],
      },
    },
    {
      id: "negative-donut",
      type: "STATUS_DISTRIBUTION",
      title: "含负值环图",
      objectCode: "orders",
      width: "HALF",
      sortOrder: 2,
      state: "READY",
      data: {
        display: "DONUT",
        items: [
          { optionKey: "positive", label: "正值", color: "GREEN", value: 8 },
          { optionKey: "negative", label: "负值", color: "RED", value: -4 },
        ],
      },
    },
    {
      id: "zero-donut",
      type: "STATUS_DISTRIBUTION",
      title: "全零环图",
      objectCode: "orders",
      width: "HALF",
      sortOrder: 3,
      state: "READY",
      data: {
        display: "DONUT",
        items: [{ optionKey: "zero", label: "零值", color: "GRAY", value: 0 }],
      },
    },
  ],
} satisfies DashboardRuntimeResult;

function emptyOverview(
  role: DashboardRuntimeResult["role"],
): DashboardRuntimeResult {
  return {
    title: "工作台",
    period: runtime.period,
    widgets: [],
    state: "UNCONFIGURED",
    role,
  };
}
