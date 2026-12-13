import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import type { AuthApi } from "./auth-api";
import { LoginForm } from "./login-form";

const personalInvitations = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/browser-client", () => ({
  browserApiClient: { GET: personalInvitations },
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

function renderForm(ui: ReactNode) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            mutations: { retry: false },
            queries: { retry: false },
          },
        })
      }
    >
      {ui}
    </QueryClientProvider>,
  );
}

function baseApi(): AuthApi {
  return {
    requestRegisterCode: vi.fn(),
    register: vi.fn(),
    login: vi.fn(),
    requestPasswordResetCode: vi.fn(),
    resetPassword: vi.fn(),
    listWorkspaces: vi.fn().mockResolvedValue([]),
  };
}

describe("LoginForm", () => {
  it("enters the platform after an administrator logs in", async () => {
    const api = baseApi();
    vi.mocked(api.login).mockResolvedValue({
      accepted: true,
      user: {
        id: "admin-1",
        displayName: "平台管理员",
        phone: "+8615562266465",
        isPlatformAdmin: true,
      },
    });
    const navigate = vi.fn();
    renderForm(
      <LoginForm
        api={api}
        navigate={navigate}
        device={{ key: "device-test", summary: "Vitest browser" }}
      />,
    );

    fireEvent.change(screen.getByLabelText("手机号"), {
      target: { value: "15562266465" },
    });
    fireEvent.change(screen.getByLabelText("密码"), {
      target: { value: "account-password1" },
    });
    fireEvent.click(screen.getByRole("button", { name: /登\s*录/ }));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/platform"));
  });

  it("marks invalid fields in place without a second banner", async () => {
    const api = baseApi();
    renderForm(
      <LoginForm
        api={api}
        navigate={vi.fn()}
        device={{ key: "device-test", summary: "Vitest browser" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /登\s*录/ }));

    expect(await screen.findByText("请输入密码。")).toBeInTheDocument();
    expect(screen.getByLabelText("手机号")).toHaveAccessibleDescription(
      "请输入有效的中国大陆手机号。",
    );
    expect(screen.getByLabelText("密码")).toHaveAccessibleDescription(
      "请输入密码。",
    );
    expect(screen.queryByText(/请检查手机号和密码/)).not.toBeInTheDocument();
    expect(api.login).not.toHaveBeenCalled();
  });

  it("says the device was signed out in one line, with the reason on demand", () => {
    renderForm(
      <LoginForm
        api={baseApi()}
        navigate={vi.fn()}
        signedOut
        device={{ key: "device-test", summary: "Vitest browser" }}
      />,
    );

    expect(screen.getByText("这台设备已退出登录")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /密码在其他设备上修改或重置过/ }),
    ).toBeInTheDocument();
  });

  it("offers an explicit password visibility control", () => {
    const api = baseApi();
    renderForm(
      <LoginForm
        api={api}
        navigate={vi.fn()}
        device={{ key: "device-test", summary: "Vitest browser" }}
      />,
    );

    const password = screen.getByLabelText("密码");
    fireEvent.click(screen.getByRole("button", { name: "显示密码" }));
    expect(password).toHaveAttribute("type", "text");
  });

  it("shows field errors under the fields without a request id", async () => {
    const api = baseApi();
    vi.mocked(api.login).mockRejectedValue({
      code: "VALIDATION_FAILED",
      message: "提交内容有误，请检查后重试。",
      fieldErrors: { phone: ["手机号格式错误"] },
      requestId: "req_login_123",
      status: 400,
    });
    renderForm(
      <LoginForm
        api={api}
        navigate={vi.fn()}
        device={{ key: "device-test", summary: "Vitest browser" }}
      />,
    );

    fireEvent.change(screen.getByLabelText("手机号"), {
      target: { value: "13800138000" },
    });
    fireEvent.change(screen.getByLabelText("密码"), {
      target: { value: "account-password1" },
    });
    fireEvent.click(screen.getByRole("button", { name: /登\s*录/ }));

    expect(await screen.findByText("手机号格式错误")).toBeInTheDocument();
    expect(screen.queryByText(/req_login_123/)).toBeNull();
    expect(screen.queryByText("提交内容有误，请检查后重试。")).toBeNull();
  });

  it("prevents duplicate submit and preserves an authorized return path", async () => {
    const api = baseApi();
    let finishLogin:
      ((value: Awaited<ReturnType<AuthApi["login"]>>) => void) | undefined;
    vi.mocked(api.login).mockImplementation(
      () =>
        new Promise((resolve) => {
          finishLogin = resolve;
        }),
    );
    const navigate = vi.fn();
    renderForm(
      <LoginForm
        api={api}
        navigate={navigate}
        returnTo="/account/security"
        device={{ key: "device-test", summary: "Vitest browser" }}
      />,
    );

    fireEvent.change(screen.getByLabelText("手机号"), {
      target: { value: "13800138000" },
    });
    fireEvent.change(screen.getByLabelText("密码"), {
      target: { value: "account-password1" },
    });
    const submit = screen.getByRole("button", { name: /登\s*录/ });
    fireEvent.click(submit);
    fireEvent.click(submit);

    await waitFor(() => expect(api.login).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "正在登录…" })).toBeDisabled();

    finishLogin?.({
      accepted: true,
      user: {
        id: "user-1",
        displayName: "张三",
        phone: "+8613800138000",
        isPlatformAdmin: false,
      },
    });
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith("/account/security"),
    );
  });

  it.each([
    ["invite-a", "/invitations/invite-a"],
    ["other-invite", "/waiting"],
  ])("checks ownership before returning to %s", async (id, expected) => {
    const api = baseApi();
    vi.mocked(api.login).mockResolvedValue({
      accepted: true,
      user: {
        id: "user-1",
        displayName: "张三",
        phone: "+8613800138000",
        isPlatformAdmin: false,
      },
    });
    personalInvitations.mockResolvedValueOnce({ data: [{ id: "invite-a" }] });
    const navigate = vi.fn();
    renderForm(
      <LoginForm
        api={api}
        navigate={navigate}
        returnTo={`/invitations/${id}`}
        device={{ key: "device-test", summary: "Vitest browser" }}
      />,
    );
    fireEvent.change(screen.getByLabelText("手机号"), {
      target: { value: "13800138000" },
    });
    fireEvent.change(screen.getByLabelText("密码"), {
      target: { value: "account-password1" },
    });
    fireEvent.click(screen.getByRole("button", { name: /登\s*录/ }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith(expected));
    expect(personalInvitations).toHaveBeenCalledWith("/api/v1/me/invitations");
  });

  it("keeps an authenticated login committed when workspace discovery fails", async () => {
    const api = baseApi();
    vi.mocked(api.login).mockResolvedValue({
      accepted: true,
      user: {
        id: "user-1",
        displayName: "张三",
        phone: "+8613800138000",
        isPlatformAdmin: false,
      },
    });
    vi.mocked(api.listWorkspaces).mockRejectedValue(new Error("network"));
    const navigate = vi.fn();
    renderForm(
      <LoginForm
        api={api}
        navigate={navigate}
        device={{ key: "device-test", summary: "Vitest browser" }}
      />,
    );

    fireEvent.change(screen.getByLabelText("手机号"), {
      target: { value: "13800138000" },
    });
    fireEvent.change(screen.getByLabelText("密码"), {
      target: { value: "account-password1" },
    });
    fireEvent.click(screen.getByRole("button", { name: /登\s*录/ }));

    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/workspaces"));
    expect(api.login).toHaveBeenCalledOnce();
  });
});
