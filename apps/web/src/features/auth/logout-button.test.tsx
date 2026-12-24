import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LogoutButton } from "./logout-button";

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  replace: vi.fn(),
  showError: vi.fn(),
}));

vi.mock("antd", async (importOriginal) => {
  const actual = await importOriginal<typeof import("antd")>();
  return { ...actual, message: { ...actual.message, error: mocks.showError } };
});

vi.mock("@/lib/api/browser-client", () => ({
  browserApiClient: { POST: mocks.post },
}));

describe("LogoutButton", () => {
  beforeEach(() => {
    mocks.replace.mockClear();
    vi.stubGlobal(
      "window",
      Object.create(window, {
        location: { value: { replace: mocks.replace } },
      }),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("leaves the document and its cached workspace data on successful logout", async () => {
    mocks.post.mockResolvedValueOnce({ response: { ok: true } });
    render(<LogoutButton />);
    fireEvent.click(screen.getByRole("button", { name: /退出登录/ }));
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith("/login"));
  });

  it("recovers from a network failure so the user can retry", async () => {
    mocks.post.mockRejectedValueOnce(new Error("network unavailable"));
    render(<LogoutButton />);
    const button = screen.getByRole("button", { name: /退出登录/ });

    fireEvent.click(button);

    await waitFor(() =>
      expect(mocks.showError).toHaveBeenCalledWith("退出失败，请稍后重试。"),
    );
    expect(button).not.toBeDisabled();
    expect(mocks.replace).not.toHaveBeenCalled();
  });
});
