import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  workspaceNavigation,
  workspaceNavigationGroups,
  workspaceSettingsNavigation,
} from "@/components/navigation/workspace-navigation";

import { WorkspaceShell } from "./workspace-shell";

const mocks = vi.hoisted(() => ({
  pathname: "/workspace/northwind",
  replace: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
  useRouter: () => ({ replace: mocks.replace, refresh: mocks.refresh }),
}));

const shellUser = {
  displayName: "张三",
  phone: "+8613900000001",
  isPlatformAdmin: false,
};

beforeEach(() => {
  mocks.pathname = "/workspace/northwind";
  window.localStorage.clear();
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: 1440,
  });
});

function businessObject(overrides: Record<string, unknown> = {}) {
  return {
    code: "customers",
    name: "客户资料",
    icon: null,
    sortOrder: 10,
    canCreate: true,
    canRead: true,
    canUpdate: true,
    ...overrides,
  };
}

describe("workspaceNavigation", () => {
  it("keeps management destinations for company administrators", () => {
    const items = workspaceNavigation("northwind", "TENANT_ADMIN");

    expect(items.map((item) => item.href)).toEqual([
      "/workspace/northwind",
      "/workspace/northwind/follow-ups",
      "/workspace/northwind/work",
      "/workspace/northwind/files",
      "/workspace/northwind/team",
      "/workspace/northwind/statistics",
      "/workspace/northwind/ai",
      // Administration is one 设置 entry whose pages the settings sidebar lists.
      "/workspace/northwind/settings",
      "/workspace/northwind/members",
      "/workspace/northwind/settings/daily-brief",
      "/workspace/northwind/settings/ai",
      "/workspace/northwind/settings/objects",
      "/workspace/northwind/settings/relationships",
      "/workspace/northwind/settings/dashboards/home",
      "/workspace/northwind/audit",
    ]);
    expect(items.some((item) => item.href.includes("/objects/"))).toBe(false);
  });

  it("lists the call log only once the company has calling on", () => {
    for (const role of ["TENANT_ADMIN", "EMPLOYEE"] as const) {
      const hrefs = (calls: boolean) =>
        workspaceNavigationGroups("northwind", role, { calls }).work.map(
          (item) => item.href,
        );
      expect(hrefs(false)).not.toContain("/workspace/northwind/calls");
      expect(hrefs(true)).toContain("/workspace/northwind/calls");
    }
  });

  it("lists 电话外呼 in settings only once the platform has opened calling", () => {
    const hrefs = (telephony: boolean) =>
      workspaceSettingsNavigation("northwind", { telephony }).flatMap((group) =>
        group.items.map((item) => item.href),
      );
    expect(hrefs(false)).not.toContain(
      "/workspace/northwind/settings/telephony",
    );
    expect(hrefs(true)).toContain("/workspace/northwind/settings/telephony");
    // An empty group is not shown at all.
    expect(
      workspaceSettingsNavigation("northwind").map((group) => group.label),
    ).not.toContain("集成");
  });

  it("keeps employees on their home and authorized business objects", () => {
    expect(workspaceNavigation("northwind", "EMPLOYEE")).toEqual([
      {
        href: "/workspace/northwind",
        label: "我的工作台",
        icon: "home",
      },
      {
        href: "/workspace/northwind/follow-ups",
        label: "跟进待办",
        icon: "calendar",
      },
      {
        href: "/workspace/northwind/work",
        label: "任务与日报",
        icon: "tasks",
      },
      { href: "/workspace/northwind/files", label: "文件与知识库", icon: "files" },
      {href:"/workspace/northwind/statistics",label:"数据分析",icon:"stats"},
      {
        href: "/workspace/northwind/ai",
        label: "AI 助手",
        icon: "ai",
      },
    ]);
  });
});

describe("WorkspaceShell", () => {
  it("orders work, business data, and management without classifying by translated labels", () => {
    render(
      <WorkspaceShell
        tenantCode="northwind"
        tenantName="百杰"
        role="TENANT_ADMIN"
        user={shellUser}
        businessObjects={[businessObject({ name: "成员管理" })]}
      >
        <p>内容</p>
      </WorkspaceShell>,
    );
    expect(
      screen
        .getAllByRole("navigation")
        .map((nav) => nav.getAttribute("aria-label")),
    ).toEqual(["工作", "业务数据", "设置"]);
    expect(
      within(screen.getByRole("navigation", { name: "业务数据" })).getByRole(
        "link",
        { name: "成员管理" },
      ),
    ).toHaveAttribute("href", "/workspace/northwind/objects/customers");
  });

  it("keeps employee navigation free of administrator destinations", () => {
    render(
      <WorkspaceShell
        tenantCode="northwind"
        tenantName="百杰"
        role="EMPLOYEE"
        user={shellUser}
        businessObjects={[
          businessObject(),
          businessObject({ code: "leads", name: "获客", sortOrder: 20 }),
        ]}
      >
        <p>内容</p>
      </WorkspaceShell>,
    );

    const business = screen.getByRole("navigation", { name: "业务数据" });
    const system = screen.getByRole("navigation", { name: "工作" });

    expect(
      within(business).getByRole("link", { name: "客户资料" }),
    ).toHaveAttribute("href", "/workspace/northwind/objects/customers");
    expect(
      within(business).getByRole("link", { name: "获客" }),
    ).toHaveAttribute("href", "/workspace/northwind/objects/leads");
    expect(
      within(system).getByRole("link", { name: "我的工作台" }),
    ).toHaveAttribute("href", "/workspace/northwind");
    expect(
      within(system).queryByRole("link", { name: "成员管理" }),
    ).not.toBeInTheDocument();
    expect(
      within(system).queryByRole("link", { name: "设置" }),
    ).not.toBeInTheDocument();
    expect(
      within(business).queryByRole("link", { name: "成员管理" }),
    ).not.toBeInTheDocument();
  });

  it("shows management destinations to company administrators", () => {
    render(
      <WorkspaceShell
        tenantCode="northwind"
        tenantName="百杰"
        role="TENANT_ADMIN"
        user={shellUser}
        businessObjects={[]}
      >
        <p>内容</p>
      </WorkspaceShell>,
    );

    // The work sidebar keeps administration behind one 设置 entry…
    const system = screen.getByRole("navigation", { name: "设置" });
    expect(within(system).getByRole("link", { name: "设置" })).toHaveAttribute(
      "href",
      "/workspace/northwind/settings",
    );
    expect(screen.queryByRole("link", { name: "公司审计" })).toBeNull();
  });

  it("swaps the sidebar for the settings pages inside administration", () => {
    mocks.pathname = "/workspace/northwind/members";
    render(
      <WorkspaceShell
        tenantCode="northwind"
        tenantName="百杰"
        role="TENANT_ADMIN"
        user={shellUser}
        businessObjects={[]}
      >
        <p>内容</p>
      </WorkspaceShell>,
    );

    expect(screen.getByRole("link", { name: "返回工作区" })).toHaveAttribute(
      "href",
      "/workspace/northwind",
    );
    expect(
      within(screen.getByRole("navigation", { name: "成员与权限" })).getByRole(
        "link",
        { name: "成员" },
      ),
    ).toHaveAttribute("href", "/workspace/northwind/members");
    expect(
      within(screen.getByRole("navigation", { name: "安全" })).getByRole(
        "link",
        { name: "公司审计" },
      ),
    ).toHaveAttribute("href", "/workspace/northwind/audit");
  });

  it("highlights only the most specific workspace destination", () => {
    mocks.pathname = "/workspace/northwind/settings/objects";
    render(
      <WorkspaceShell
        tenantCode="northwind"
        tenantName="百杰"
        role="TENANT_ADMIN"
        user={shellUser}
        businessObjects={[]}
      >
        <p>设置内容</p>
      </WorkspaceShell>,
    );

    const data = screen.getByRole("navigation", { name: "数据" });
    expect(within(data).getByRole("link", { name: "业务表" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("link", { name: "概览" })).not.toHaveAttribute(
      "aria-current",
    );
    expect(
      screen.getByRole("link", { name: "返回工作区" }),
    ).not.toHaveAttribute("aria-current");
  });

  it.each([false, true])(
    "does not highlight the overview on the calling page (enabled: %s)",
    (telephony) => {
      mocks.pathname = "/workspace/northwind/settings/telephony";
      render(
        <WorkspaceShell
          tenantCode="northwind"
          tenantName="百杰"
          role="TENANT_ADMIN"
          user={shellUser}
          businessObjects={[]}
          telephony={telephony}
        >
          <p>电话设置</p>
        </WorkspaceShell>,
      );
      expect(screen.getByRole("link", { name: "概览" })).not.toHaveAttribute(
        "aria-current",
      );
      const link = screen.queryByRole("link", { name: "电话外呼" });
      if (telephony) expect(link).toHaveAttribute("aria-current", "page");
      else expect(link).toBeNull();
    },
  );

  it("never treats the workspace root as active on a business table route", () => {
    mocks.pathname = "/workspace/northwind/objects/customers";
    render(
      <WorkspaceShell
        tenantCode="northwind"
        tenantName="百杰"
        role="TENANT_ADMIN"
        user={shellUser}
        businessObjects={[businessObject()]}
      >
        <p>客户资料</p>
      </WorkspaceShell>,
    );

    expect(
      screen.getByRole("link", { name: "管理工作台" }),
    ).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "客户资料" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("draws each business table with its chosen icon and the default when none or an unknown one is stored", () => {
    const { container } = render(
      <WorkspaceShell
        tenantCode="northwind"
        tenantName="百杰"
        role="TENANT_ADMIN"
        user={shellUser}
        businessObjects={[
          businessObject({
            code: "customers",
            name: "客户",
            icon: "team",
            sortOrder: 1,
          }),
          businessObject({
            code: "orders",
            name: "订单",
            icon: null,
            sortOrder: 2,
          }),
          businessObject({
            code: "legacy",
            name: "旧表",
            icon: "contacts",
            sortOrder: 3,
          }),
        ]}
      >
        <p>内容</p>
      </WorkspaceShell>,
    );
    const iconOf = (name: string) =>
      screen
        .getByRole("link", { name })
        .querySelector("[data-icon]")
        ?.getAttribute("data-icon");
    expect(iconOf("客户")).toBe("team");
    expect(iconOf("订单")).toBe("table");
    expect(iconOf("旧表")).toBe("table");
    expect(
      container.querySelectorAll('nav[aria-label="业务数据"] [data-icon]'),
    ).toHaveLength(3);
  });

  it("renders business object links in the order supplied by the server", () => {
    render(
      <WorkspaceShell
        tenantCode="northwind"
        tenantName="百杰"
        role="EMPLOYEE"
        user={shellUser}
        businessObjects={[
          businessObject({ code: "leads", name: "获客" }),
          businessObject({ code: "customers", name: "客户资料" }),
        ]}
      >
        <p>内容</p>
      </WorkspaceShell>,
    );

    const links = within(
      screen.getByRole("navigation", { name: "业务数据" }),
    ).getAllByRole("link");

    expect(links.map((link) => link.textContent?.replace(/\s+/g, ""))).toEqual([
      "获客",
      "客户资料",
    ]);
  });

  it("explains an empty business navigation instead of rendering a bare group", () => {
    render(
      <WorkspaceShell
        tenantCode="northwind"
        tenantName="百杰"
        role="EMPLOYEE"
        user={shellUser}
        businessObjects={[]}
      >
        <p>内容</p>
      </WorkspaceShell>,
    );

    expect(
      screen.queryByRole("navigation", { name: "业务数据" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("尚无已授权的业务对象")).toBeInTheDocument();
  });

  it("offers company administrators a first-table entry when navigation is empty", () => {
    render(
      <WorkspaceShell
        tenantCode="northwind"
        tenantName="百杰"
        role="TENANT_ADMIN"
        user={shellUser}
        businessObjects={[]}
      >
        <p>内容</p>
      </WorkspaceShell>,
    );

    expect(screen.getByText("还没有已发布的业务表")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "创建第一张业务表" }),
    ).toHaveAttribute("href", "/workspace/northwind/settings/objects/new");
  });

  it("keeps the workspace identity and role visible", () => {
    render(
      <WorkspaceShell
        tenantCode="northwind"
        tenantName="百杰"
        role="TENANT_ADMIN"
        user={shellUser}
        businessObjects={[]}
      >
        <p>内容</p>
      </WorkspaceShell>,
    );

    expect(screen.getAllByText("百杰").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole("button", { name: /张三/ })).toBeInTheDocument();
    expect(screen.queryByText("northwind")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /张三/ }));
    expect(screen.getByRole("link", { name: "切换工作区" })).toHaveAttribute(
      "href",
      "/workspaces",
    );
  });

  it("labels an employee in the user menu", () => {
    render(
      <WorkspaceShell
        tenantCode="northwind"
        tenantName="百杰"
        role="EMPLOYEE"
        user={shellUser}
        businessObjects={[]}
      >
        <p>内容</p>
      </WorkspaceShell>,
    );

    expect(screen.getByRole("button", { name: /张三/ })).toBeInTheDocument();
    expect(screen.getByText("员工")).toBeInTheDocument();
  });

  it("uses the same independent navigation and content scroll contract", () => {
    render(
      <WorkspaceShell
        tenantCode="northwind"
        tenantName="百杰"
        role="EMPLOYEE"
        user={shellUser}
        businessObjects={[]}
      >
        <p>内容</p>
      </WorkspaceShell>,
    );

    expect(screen.getByTestId("sidebar-navigation-scroll")).toHaveAttribute(
      "data-scroll-region",
      "navigation",
    );
    expect(screen.getByRole("main")).toHaveAttribute(
      "data-scroll-region",
      "main",
    );
  });
});
