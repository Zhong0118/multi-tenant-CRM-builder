import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  buildTenantSetupSteps,
  TenantSetupProgress,
} from "./tenant-setup-progress";

describe("TenantSetupProgress", () => {
  it("keeps invitation as the current step for a new draft company", () => {
    render(
      <TenantSetupProgress
        tenantStatus="DRAFT"
        invitationStatus="PENDING"
        activeAdminCount={0}
        objects={[]}
      />,
    );

    expect(screen.getByText("公司已创建").closest("li")).toHaveAttribute(
      "data-state",
      "complete",
    );
    expect(screen.getByText("管理员已接受").closest("li")).toHaveAttribute(
      "aria-current",
      "step",
    );
    expect(screen.getByText("公司已启用").closest("li")).toHaveAttribute(
      "data-state",
      "upcoming",
    );
    expect(
      screen.getByText("首位管理员接受后才会出现启用动作"),
    ).toBeInTheDocument();
  });

  it("makes enable current after the first admin accepts", () => {
    render(
      <TenantSetupProgress
        tenantStatus="DRAFT"
        invitationStatus="ACCEPTED"
        activeAdminCount={1}
        objects={[]}
      />,
    );

    expect(screen.getByText("管理员已接受").closest("li")).toHaveAttribute(
      "data-state",
      "complete",
    );
    expect(screen.getByText("公司已启用").closest("li")).toHaveAttribute(
      "aria-current",
      "step",
    );
    expect(
      screen.getByText("管理员门槛已满足，可以启用公司"),
    ).toBeInTheDocument();
  });

  it("points an enabled empty company at handmade tables instead of a required template", () => {
    render(
      <TenantSetupProgress
        tenantStatus="ACTIVE"
        invitationStatus="ACCEPTED"
        activeAdminCount={1}
        objects={[]}
      />,
    );

    expect(screen.getByText("公司已启用").closest("li")).toHaveAttribute(
      "data-state",
      "complete",
    );
    expect(screen.getByText("创建并发布业务表").closest("li")).toHaveAttribute(
      "aria-current",
      "step",
    );
    expect(
      screen.getByText("可由公司管理员手工创建，模板不是必选项"),
    ).toBeInTheDocument();
  });

  const live = { status: "ACTIVE", published: true } as const;
  const draft = { status: "DRAFT", published: false } as const;
  const archived = { status: "ARCHIVED", published: true } as const;

  it("completes setup when the company has published tables in use", () => {
    render(
      <TenantSetupProgress
        tenantStatus="ACTIVE"
        activeAdminCount={2}
        objects={Array.from({ length: 6 }, () => live)}
      />,
    );

    const step = screen.getByText("创建并发布业务表").closest("li");
    expect(step).toHaveAttribute("data-state", "complete");
    expect(step).not.toHaveAttribute("aria-current");
    expect(step).toHaveTextContent("已发布 6 张业务表，成员按权限使用");
  });

  it.each([
    ["ACTIVE", [draft], "current", "1 张业务表草稿"],
    ["ACTIVE", [archived], "current", "均已停用"],
    [
      "ACTIVE",
      [live, draft, archived],
      "complete",
      "已发布 1 张业务表，另有 1 张未发布",
    ],
    ["SUSPENDED", [live], "upcoming", "公司已暂停"],
    ["CLOSED", [live], "upcoming", "公司已关闭"],
  ] as const)(
    "shows the table state for %s with %j",
    (tenantStatus, objects, state, text) => {
      const step = buildTenantSetupSteps({
        tenantStatus,
        activeAdminCount: 1,
        objects,
      }).find((step) => step.key === "tables");
      expect(step?.state).toBe(state);
      expect(step?.description).toContain(text);
    },
  );
});

it("requires a currently active admin even after historical invitation acceptance", () => {
  const steps = buildTenantSetupSteps({
    tenantStatus: "DRAFT",
    invitationStatus: "ACCEPTED",
    activeAdminCount: 0,
    objects: [],
  });
  expect(steps.find((step) => step.key === "enabled")?.state).toBe("upcoming");
  expect(steps.find((step) => step.key === "accepted")?.description).toContain(
    "没有有效",
  );
});
it("does not report draft objects as published or closed companies as activatable", () => {
  const steps = buildTenantSetupSteps({
    tenantStatus: "CLOSED",
    invitationStatus: "ACCEPTED",
    activeAdminCount: 1,
    objects: [{ status: "DRAFT", published: false }],
  });
  expect(steps.find((step) => step.key === "enabled")?.description).toContain(
    "已关闭",
  );
  expect(steps.find((step) => step.key === "tables")?.state).not.toBe(
    "complete",
  );
});

it("treats admins without an invitation row as invited", () => {
  const steps = buildTenantSetupSteps({
    tenantStatus: "ACTIVE",
    activeAdminCount: 2,
    objects: [],
  });
  const invited = steps.find((step) => step.key === "invited");
  expect(invited?.state).toBe("complete");
  expect(invited?.description).toBe("已有公司管理员，无邀请记录");
});
