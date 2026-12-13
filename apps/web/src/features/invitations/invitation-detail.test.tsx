import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

import {
  InvitationDetail,
  type InvitationApi,
  type PersonalInvitation,
} from "./invitation-detail";

const pendingInvitation: PersonalInvitation = {
  id: "invitation-a",
  tenantId: "tenant-a",
  tenantCode: "northwind",
  tenantName: "北辰客户服务",
  targetPhone: "+8613800138000",
  role: "EMPLOYEE",
  status: "PENDING",
  expiresAt: "2026-08-23T08:00:00.000Z",
};

function createApi(): InvitationApi {
  return {
    accept: vi.fn().mockResolvedValue({
      id: "member-a",
      tenantId: "tenant-a",
      userId: "user-a",
      role: "EMPLOYEE",
      status: "ACTIVE",
    }),
    decline: vi.fn().mockResolvedValue({ accepted: true }),
    listWorkspaces: vi.fn().mockResolvedValue([
      {
        tenantId: "tenant-a",
        tenantCode: "northwind",
        tenantName: "北辰客户服务",
        tenantStatus: "ACTIVE",
        memberId: "member-a",
        memberStatus: "ACTIVE",
        role: "EMPLOYEE",
      },
    ]),
  };
}

describe("InvitationDetail", () => {
  it.each([
    ["PENDING", false],
    ["ACCEPTED", true],
    ["DECLINED", true],
    ["REVOKED", true],
    ["EXPIRED", true],
  ] as const)(
    "offers the two answers only for a %s invitation that is still pending",
    (status, disabled) => {
      render(
        <InvitationDetail
          invitation={{ ...pendingInvitation, status }}
          api={createApi()}
          onNavigate={vi.fn()}
        />,
      );

      // A settled invitation shows no dead buttons, only the way back.
      if (disabled) {
        expect(
          screen.queryByRole("button", { name: "接受邀请" }),
        ).not.toBeInTheDocument();
        expect(
          screen.queryByRole("button", { name: "拒绝邀请" }),
        ).not.toBeInTheDocument();
        expect(
          screen.getByRole("link", { name: "返回公司邀请" }),
        ).toHaveAttribute("href", "/waiting");
        return;
      }
      expect(screen.getByRole("button", { name: "接受邀请" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "拒绝邀请" })).toBeEnabled();
    },
  );

  it("hides tenant-sensitive details for an unavailable or mismatched invitation", () => {
    render(
      <InvitationDetail unavailable api={createApi()} onNavigate={vi.fn()} />,
    );

    expect(screen.getByText("邀请不可用")).toBeInTheDocument();
    expect(screen.queryByText("北辰客户服务")).not.toBeInTheDocument();
    expect(screen.queryByText("northwind")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "接受邀请" }),
    ).not.toBeInTheDocument();
  });

  it.each([
    ["ACCEPTED", "该邀请已接受"],
    ["DECLINED", "你已拒绝该邀请"],
    ["REVOKED", "该邀请已由公司管理员撤销"],
    ["EXPIRED", "该邀请已过期"],
  ] as const)("shows a result panel for a %s invitation", (status, result) => {
    render(
      <InvitationDetail
        invitation={{ ...pendingInvitation, status }}
        api={createApi()}
        onNavigate={vi.fn()}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(result);
  });

  it("disables both actions while accepting and enters the sole active workspace", async () => {
    let finishAccept:
      | ((value: Awaited<ReturnType<InvitationApi["accept"]>>) => void)
      | undefined;
    const api = createApi();
    vi.mocked(api.accept).mockImplementation(
      () =>
        new Promise((resolve) => {
          finishAccept = resolve;
        }),
    );
    const onNavigate = vi.fn();
    render(
      <InvitationDetail
        invitation={pendingInvitation}
        api={api}
        onNavigate={onNavigate}
      />,
    );

    const acceptButton = screen.getByRole("button", { name: "接受邀请" });
    const declineButton = screen.getByRole("button", { name: "拒绝邀请" });
    fireEvent.click(acceptButton);
    await waitFor(() => {
      expect(acceptButton).toBeDisabled();
      expect(declineButton).toBeDisabled();
    });

    finishAccept?.({
      id: "member-a",
      tenantId: "tenant-a",
      userId: "user-a",
      role: "EMPLOYEE",
      status: "ACTIVE",
    });

    await waitFor(() => {
      expect(onNavigate).toHaveBeenCalledWith("/workspace/northwind");
    });
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("allows retry when accepting the invitation itself fails", async () => {
    const api = createApi();
    vi.mocked(api.accept).mockRejectedValueOnce(new Error("接受邀请失败"));
    render(
      <InvitationDetail
        invitation={pendingInvitation}
        api={api}
        onNavigate={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "接受邀请" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("接受邀请失败");
    expect(api.listWorkspaces).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "拒绝邀请" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: /接受邀请/ }));
    expect(await screen.findByText(/邀请已接受/)).toBeInTheDocument();
  });

  it("keeps acceptance final if the workspace lookup fails", async () => {
    const api = createApi();
    vi.mocked(api.listWorkspaces).mockRejectedValue(new Error("查询失败"));
    const onNavigate = vi.fn();
    render(
      <InvitationDetail
        invitation={pendingInvitation}
        api={api}
        onNavigate={onNavigate}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "接受邀请" }));

    expect(await screen.findByText(/暂时无法加载工作空间/)).toHaveTextContent(
      "邀请已接受",
    );
    expect(screen.getByRole("link", { name: "查看工作空间" })).toHaveAttribute(
      "href",
      "/workspaces",
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("tells the invitee to wait for platform enablement when the company is still a draft", async () => {
    const api = createApi();
    vi.mocked(api.listWorkspaces).mockResolvedValue([
      {
        tenantId: "tenant-a",
        tenantCode: "northwind",
        tenantName: "北辰客户服务",
        tenantStatus: "DRAFT",
        memberId: "member-a",
        memberStatus: "ACTIVE",
        role: "TENANT_ADMIN",
      },
    ]);
    const onNavigate = vi.fn();
    render(
      <InvitationDetail
        invitation={{ ...pendingInvitation, role: "TENANT_ADMIN" }}
        api={api}
        onNavigate={onNavigate}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "接受邀请" }));

    expect(
      await screen.findByText(/公司仍在等待平台启用/),
    ).toBeInTheDocument();
    expect(onNavigate).toHaveBeenCalledWith("/workspaces");
  });

  it("asks before declining, then offers the way back", async () => {
    const api = createApi();
    render(<InvitationDetail invitation={pendingInvitation} api={api} onNavigate={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "拒绝邀请" }));
    expect(api.decline).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "确认拒绝" }));

    await waitFor(() => expect(api.decline).toHaveBeenCalledWith(pendingInvitation.id));
    expect(await screen.findByText(/已拒绝该邀请/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /接受邀请|拒绝邀请/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "返回我的邀请" })).toHaveAttribute("href", "/waiting");
  });
});
