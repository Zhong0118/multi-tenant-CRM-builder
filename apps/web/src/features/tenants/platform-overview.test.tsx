import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

import { PlatformOverview } from "./platform-overview";

const statuses = ["DRAFT", "SUSPENDED", "CLOSED", "DRAFT"] as const;

const eightTenants = Array.from({ length: 8 }, (_, index) => ({
  id: `tenant-${index + 1}`,
  name: `公司 ${index + 1}`,
  code: `company-${index + 1}`,
  status: statuses[index % 4],
  activeAdminCount: index,
  createdAt: "2026-08-01T00:00:00.000Z",
}));

describe("PlatformOverview", () => {
  it("shows an empty state instead of zero KPI cards", () => {
    render(
      <PlatformOverview
        summary={{ total: 0, draft: 0, active: 0, suspended: 0, closed: 0 }}
        tenants={{ items: [], page: 1, limit: 8, total: 0 }}
      />,
    );
    expect(
      screen.getByRole("heading", { name: "平台总览" }),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("link", { name: "新增公司" })[0],
    ).toHaveAttribute("href", "/platform/tenants/new");
    expect(screen.queryByText("公司总数")).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "还没有公司" })).toHaveAttribute(
      "data-surface",
      "reading",
    );
  });

  it("links each company count to the matching list and shows at most eight recent companies", () => {
    render(
      <PlatformOverview
        summary={{ total: 15, draft: 4, active: 6, suspended: 3, closed: 2 }}
        tenants={{ items: eightTenants, page: 1, limit: 8, total: 15 }}
      />,
    );
    const counts = within(
      screen.getByRole("navigation", { name: "按状态查看公司" }),
    );
    for (const [name, suffix] of [
      [/公司总数 15 家/, ""],
      [/草稿 4 家/, "?status=DRAFT"],
      [/运行中 6 家/, "?status=ACTIVE"],
      [/已暂停 3 家/, "?status=SUSPENDED"],
      [/已关闭 2 家/, "?status=CLOSED"],
    ] as const) {
      expect(counts.getByRole("link", { name })).toHaveAttribute(
        "href",
        `/platform/tenants${suffix}`,
      );
    }
    expect(
      screen.getByRole("columnheader", { name: "在职管理员" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "查看全部" })).toHaveAttribute(
      "href",
      "/platform/tenants",
    );
    expect(screen.getAllByRole("row")).toHaveLength(9); // header + 8
    expect(screen.getByRole("link", { name: "公司 1" })).toHaveAttribute(
      "href",
      "/platform/tenants/tenant-1?from=overview",
    );
    expect(screen.getByRole("link", { name: /4 家草稿公司/ })).toHaveAttribute(
      "href",
      "/platform/tenants?status=DRAFT",
    );
    expect(screen.queryByText("今日新增记录")).not.toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "最近创建的公司" }),
    ).toHaveAttribute("data-surface", "data");
  });

  it("keeps zero counts quiet and names the latest real change", () => {
    const { container } = render(
      <PlatformOverview
        summary={{ total: 3, draft: 0, active: 3, suspended: 0, closed: 0 }}
        tenants={{ items: [], page: 1, limit: 8, total: 3 }}
        latestChange={{
          id: "audit-1",
          tenantId: "tenant-1",
          tenantName: "星云科技",
          actorType: "USER",
          actorId: "user-1",
          actorName: "刘洋",
          action: "platform.tenant.created",
          resourceType: "tenant",
          resourceId: "tenant-1",
          before: null,
          after: null,
          reason: null,
          requestId: "req-1",
          ip: null,
          createdAt: "2026-10-24T08:54:00.000Z",
        }}
      />,
    );
    expect(screen.getByText("没有待开通的草稿公司")).toBeInTheDocument();
    expect(screen.getByText("没有暂停的公司")).toBeInTheDocument();
    expect(
      within(
        screen.getByRole("navigation", { name: "按状态查看公司" }),
      ).getAllByRole("link"),
    ).toHaveLength(2);
    expect(
      screen.queryByRole("link", { name: /家暂停公司/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /最近一次变更/ }),
    ).toHaveTextContent("星云科技 · 刘洋 创建公司，10/24 16:54");
    // Only the running count is highlighted.
    expect(
      container.querySelectorAll("[class*='kpiDanger'], [class*='kpiWarning']"),
    ).toHaveLength(0);
  });

  it("surfaces service exceptions without conflating email setup and development mode", () => {
    render(
      <PlatformOverview
        summary={{ total: 1, draft: 1, active: 0, suspended: 0, closed: 0 }}
        tenants={{ items: [], page: 1, limit: 8, total: 1 }}
        services={[
          {
            key: "mail",
            label: "邮件",
            status: "ACTION_REQUIRED",
            detail: "未设置发件人",
          },
          {
            key: "sms",
            label: "短信",
            status: "DEVELOPMENT",
            detail: "开发模式",
          },
        ]}
      />,
    );
    expect(screen.getByRole("link", { name: "系统设置" })).toHaveAttribute(
      "href",
      "/platform/settings",
    );
    expect(screen.getByText("需处理")).toBeInTheDocument();
    expect(screen.getByText("未设置发件人")).toBeVisible();
    expect(screen.getByText("开发模式")).toBeInTheDocument();
  });
  it("describes mail configuration without claiming delivery readiness", () => {
    render(
      <PlatformOverview
        summary={{ total: 0, draft: 0, active: 0, suspended: 0, closed: 0 }}
        tenants={{ items: [], page: 1, limit: 8, total: 0 }}
        services={[
          { key: "mail", label: "邮件", status: "READY", detail: "配置有效" },
        ]}
      />,
    );
    expect(screen.getByText("已配置")).toBeVisible();
  });

  it("says when the latest change could not be read", () => {
    render(
      <PlatformOverview
        summary={{ total: 1, draft: 1, active: 0, suspended: 0, closed: 0 }}
        tenants={{ items: [], page: 1, limit: 8, total: 1 }}
        latestChange="unavailable"
      />,
    );
    expect(screen.getByRole("link", { name: /暂时无法读取/ })).toHaveAttribute(
      "href",
      "/platform/audit",
    );
  });
});
