import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { workspaceDestination } from "./workspace-access";

import { WorkspaceList, type WorkspaceView } from "./workspace-list";

const workspaces: WorkspaceView[] = [
  {
    tenantId: "tenant-active",
    tenantCode: "northwind",
    tenantName: "北辰客户服务",
    tenantStatus: "ACTIVE",
    memberId: "member-active",
    memberStatus: "ACTIVE",
    role: "TENANT_ADMIN",
  },
  {
    tenantId: "tenant-suspended",
    tenantCode: "suspended",
    tenantName: "暂停服务公司",
    tenantStatus: "SUSPENDED",
    memberId: "member-suspended",
    memberStatus: "ACTIVE",
    role: "EMPLOYEE",
  },
  {
    tenantId: "tenant-disabled",
    tenantCode: "disabled",
    tenantName: "成员停用公司",
    tenantStatus: "ACTIVE",
    memberId: "member-disabled",
    memberStatus: "DISABLED",
    role: "EMPLOYEE",
  },
];

describe("WorkspaceList", () => {
  it("links active workspaces and keeps inactive entries visible with reasons", () => {
    render(<WorkspaceList workspaces={workspaces} />);

    expect(
      screen.getByRole("link", { name: /进入北辰客户服务/ }),
    ).toHaveAttribute("href", "/workspace/northwind");
    expect(screen.getByText("公司工作区已暂停")).toBeInTheDocument();
    expect(screen.getByText("你的成员资格已停用")).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /进入暂停服务公司/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /进入成员停用公司/ }),
    ).not.toBeInTheDocument();
  });

  it("keeps the chooser visible after an unavailable workspace link", () => {
    expect(
      workspaceDestination(workspaces, {
        unavailable: true,
        isPlatformAdmin: false,
      }),
    ).toBeNull();
    render(<WorkspaceList workspaces={workspaces} />);
    expect(
      screen.getByRole("link", { name: /进入北辰客户服务/ }),
    ).toBeVisible();
  });

  it("automatically enters the only active workspace", () => {
    expect(
      workspaceDestination(workspaces, {
        unavailable: false,
        isPlatformAdmin: false,
      }),
    ).toBe("/workspace/northwind");
  });

  it("sends standalone users to invitations and keeps management available to platform admins", () => {
    expect(
      workspaceDestination([], { unavailable: false, isPlatformAdmin: false }),
    ).toBe("/waiting");
    expect(
      workspaceDestination([], { unavailable: false, isPlatformAdmin: true }),
    ).toBeNull();
  });
});
