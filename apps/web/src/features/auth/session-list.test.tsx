import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  formatWhen,
  SessionList,
  type SecurityApi,
  type SecuritySession,
} from "./session-list";

const sessions: SecuritySession[] = [
  {
    id: "current-session",
    deviceSummary: "Chrome · macOS",
    ipSummary: "203.0.113.10",
    isCurrent: true,
    createdAt: "2026-08-20T08:00:00.000Z",
    lastUsedAt: "2026-08-20T10:00:00.000Z",
    expiresAt: "2026-09-20T08:00:00.000Z",
  },
  {
    id: "other-session",
    deviceSummary: "Safari · iPhone",
    ipSummary: "203.0.113.11",
    isCurrent: false,
    createdAt: "2026-08-19T08:00:00.000Z",
    lastUsedAt: "2026-08-19T10:00:00.000Z",
    expiresAt: "2026-09-19T08:00:00.000Z",
  },
  {
    id: "revoked-session",
    deviceSummary: "Edge · Windows",
    ipSummary: "203.0.113.12",
    isCurrent: false,
    createdAt: "2026-08-10T08:00:00.000Z",
    expiresAt: "2026-09-10T08:00:00.000Z",
    revokedAt: "2026-08-18T08:00:00.000Z",
  },
];

function renderSecurity(api: SecurityApi) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: { mutations: { retry: false } },
        })
      }
    >
      <SessionList initialSessions={sessions} api={api} />
    </QueryClientProvider>,
  );
}

describe("SessionList", () => {
  it("keeps revoked and expired sessions in a separate login history view", () => {
    const api: SecurityApi = {
      revokeSession: vi.fn(),
      changePassword: vi.fn(),
    };
    renderSecurity(api);

    expect(screen.getByRole("radio", { name: /活跃设备/ })).toBeChecked();
    expect(screen.queryByText("Edge · Windows")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("radio", { name: /登录历史/ }));

    expect(screen.getByText("Edge · Windows")).toBeInTheDocument();
    expect(screen.getByText("已撤销")).toBeInTheDocument();
  });

  it("marks the current session and revokes only another session after confirmation", async () => {
    const revokedAt = "2026-08-21T11:30:00.000Z";
    const api: SecurityApi = {
      revokeSession: vi.fn().mockResolvedValue({ accepted: true }),
      changePassword: vi.fn(),
      listSessions: vi.fn().mockResolvedValue({
        items: [{ ...sessions[1], revokedAt }, sessions[2]],
        page: 1,
        limit: 10,
        total: 2,
      }),
    };
    renderSecurity(api);

    expect(screen.getByText("当前会话")).toBeInTheDocument();
    expect(screen.getByText("203.0.113.10")).toBeInTheDocument();
    expect(screen.getByText("203.0.113.11")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /撤\s*销/ })).toHaveLength(1);

    fireEvent.click(
      screen.getByRole("button", { name: /撤销 Safari · iPhone/ }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "确认撤销" }));

    await waitFor(() =>
      expect(api.revokeSession).toHaveBeenCalledWith("other-session"),
    );
    await waitFor(() =>
      expect(screen.queryByText("Safari · iPhone")).not.toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("radio", { name: /登录历史/ }));
    expect(
      await screen.findByText(`撤销于 ${formatWhen(revokedAt)}`),
    ).toBeVisible();
    expect(api.listSessions).toHaveBeenCalledWith("HISTORY", 1, 10);
  });

  it("changes the password and keeps the current session", async () => {
    const api: SecurityApi = {
      revokeSession: vi.fn(),
      changePassword: vi.fn().mockResolvedValue({ accepted: true }),
      listSessions: vi.fn().mockResolvedValue({
        items: [sessions[2]],
        page: 1,
        limit: 10,
        total: 3,
      }),
    };
    renderSecurity(api);

    // The form stays folded until the person asks to change the password.
    expect(screen.queryByLabelText("当前密码")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "修改密码" }));
    fireEvent.change(screen.getByLabelText("当前密码"), {
      target: { value: "current-password" },
    });
    fireEvent.change(screen.getByLabelText("新密码"), {
      target: { value: "new-password1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "更新密码" }));

    await waitFor(() =>
      expect(api.changePassword).toHaveBeenCalledWith({
        currentPassword: "current-password",
        newPassword: "new-password1",
      }),
    );
    expect(
      await screen.findByText("密码已更新，其他设备的会话已撤销。"),
    ).toBeInTheDocument();
    expect(screen.getByText("当前会话")).toBeInTheDocument();
    expect(screen.queryByLabelText("当前密码")).not.toBeInTheDocument();
    expect(screen.queryByText("Safari · iPhone")).not.toBeInTheDocument();
    expect(await screen.findByText("登录历史 3")).toBeVisible();
  });

  it("says a wrong current password beside that field, not at the top", async () => {
    const api: SecurityApi = {
      revokeSession: vi.fn(),
      changePassword: vi.fn().mockRejectedValue({
        code: "INVALID_CREDENTIALS",
        message: "手机号或密码不正确。",
        requestId: "req_1",
        status: 401,
      }),
    };
    renderSecurity(api);
    fireEvent.click(screen.getByRole("button", { name: "修改密码" }));
    fireEvent.change(screen.getByLabelText("当前密码"), {
      target: { value: "wrong-password" },
    });
    fireEvent.change(screen.getByLabelText("新密码"), {
      target: { value: "new-password1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "更新密码" }));

    expect(await screen.findByText("当前密码不正确。")).toBeInTheDocument();
    expect(screen.queryByText(/手机号/)).not.toBeInTheDocument();
    expect(screen.queryByText(/req_1/)).not.toBeInTheDocument();
    expect(screen.getByLabelText("当前密码")).toHaveFocus();
    expect(screen.getByLabelText("当前密码")).toHaveAccessibleDescription(
      "当前密码不正确。",
    );
  });

  it("uses the active session total and lets the user inspect the next page", async () => {
    const listSessions = vi.fn().mockResolvedValue({
      items: [sessions[1]],
      page: 2,
      limit: 1,
      total: 2,
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SessionList
          initialActive={{ items: [sessions[0]], page: 1, limit: 1, total: 2 }}
          api={{
            listSessions,
            revokeSession: vi.fn(),
            changePassword: vi.fn(),
          }}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText("活跃设备 2")).toBeVisible();
    fireEvent.click(screen.getByTitle("2"));
    expect(await screen.findByText("Safari · iPhone")).toBeVisible();
    expect(listSessions).toHaveBeenCalledWith("ACTIVE", 2, 1);
  });

  it("shows a history read failure beside the history with a retry", async () => {
    const page2 = { items: [sessions[2]], page: 2, limit: 1, total: 2 };
    const api: SecurityApi = {
      revokeSession: vi.fn(),
      changePassword: vi.fn(),
      listSessions: vi
        .fn()
        .mockRejectedValueOnce(new Error("offline"))
        .mockResolvedValueOnce(page2),
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SessionList
          initialActive={{ items: [sessions[0]], page: 1, limit: 10, total: 1 }}
          initialHistory={{ items: [sessions[2]], page: 1, limit: 1, total: 2 }}
          api={api}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("radio", { name: /登录历史/ }));
    fireEvent.click(screen.getByTitle("2"));
    expect(await screen.findByText(/登录历史读取失败/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
    await waitFor(() =>
      expect(screen.queryByText(/登录历史读取失败/)).not.toBeInTheDocument(),
    );
    expect(api.listSessions).toHaveBeenNthCalledWith(2, "HISTORY", 2, 1);
  });
});

describe("formatWhen", () => {
  const now = new Date(2026, 10, 26, 15, 0);
  it("says today and yesterday, and drops the year only within it", () => {
    expect(formatWhen(new Date(2026, 10, 26, 9, 5).toISOString(), now)).toBe(
      "今天 09:05",
    );
    expect(formatWhen(new Date(2026, 10, 25, 21, 40).toISOString(), now)).toBe(
      "昨天 21:40",
    );
    expect(formatWhen(new Date(2026, 10, 3, 8, 0).toISOString(), now)).toBe(
      "11月3日 08:00",
    );
    expect(formatWhen(new Date(2025, 11, 31, 8, 0).toISOString(), now)).toBe(
      "2025年12月31日 08:00",
    );
    expect(formatWhen(undefined, now)).toBe("暂无记录");
  });
});
