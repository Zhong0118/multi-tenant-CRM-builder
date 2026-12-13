import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { AccountEmail } from "./account-email";
import { EmailResetForm } from "./email-reset-form";
import { emailApi } from "./email-api";
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: vi.fn() }),
}));
// A sent code is remembered for the tab; each test starts with none.
beforeEach(() => window.sessionStorage.clear());
it("keeps email actions hidden when delivery is unavailable", () => {
  render(
    <AccountEmail
      status="VERIFIED"
      maskedEmail="z***@example.net"
      available={false}
      newDevice={true}
    />,
  );
  expect(screen.getByText("邮件服务暂未开通")).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
});
it("offers a retry when a verified email's alert setting could not be read", () => {
  render(
    <AccountEmail
      status="VERIFIED"
      maskedEmail="z***@example.net"
      available
      newDevice={null}
    />,
  );
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.getByText("提醒设置读取失败")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
  expect(refresh).toHaveBeenCalled();
});
it("keeps the saved alert preference after a failure and retries from the switch", async () => {
  const save = vi
    .spyOn(emailApi, "device")
    .mockRejectedValueOnce({
      code: "INTERNAL_ERROR",
      status: 500,
      message: "服务暂时不可用。",
      requestId: "req_device",
    })
    .mockResolvedValueOnce({ newDeviceMailEnabled: false });
  render(
    <AccountEmail
      status="VERIFIED"
      maskedEmail="z***@example.net"
      available
      newDevice
    />,
  );
  const toggle = screen.getByRole("switch", { name: "新设备登录提醒" });
  fireEvent.click(toggle);
  expect(await screen.findByText(/提醒设置未更新.*req_device/)).toBeVisible();
  expect(toggle).toBeChecked();
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).not.toBeChecked());
  expect(screen.queryByText(/提醒设置未更新/)).toBeNull();
  save.mockRestore();
});
it("requests re-verification without submitting the masked address", async () => {
  const request = vi
    .spyOn(emailApi, "challenge")
    .mockResolvedValue({ challengeId: "id", maskedEmail: "z***@example.net" });
  render(
    <AccountEmail
      status="UNDELIVERABLE"
      maskedEmail="z***@example.net"
      available
      newDevice={true}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "重新验证" }));
  fireEvent.click(screen.getByRole("button", { name: "发送验证码" }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith({ purpose: "REVERIFY" }),
  );
  expect(await screen.findByLabelText("邮箱验证码")).toBeVisible();
  request.mockRestore();
});
it("shows the neutral recovery result and binds the code to the requested address", async () => {
  const send = vi
    .spyOn(emailApi, "forgot")
    .mockResolvedValue({
      challengeId: "opaque",
      message: "如果这个邮箱已绑定账号，你会收到验证码",
    });
  render(<EmailResetForm />);
  fireEvent.change(screen.getByLabelText("邮箱"), {
    target: { value: "sales@example.net" },
  });
  fireEvent.click(screen.getByRole("button", { name: "获取验证码" }));
  expect(
    await screen.findByText("如果这个邮箱已绑定账号，你会收到验证码"),
  ).toBeVisible();
  expect(screen.getByLabelText("邮箱")).toBeDisabled();
  send.mockRestore();
});

it("invalidates an issued verification challenge when the employee cancels", async () => {
  const send = vi
    .spyOn(emailApi, "challenge")
    .mockResolvedValue({
      challengeId: "temporary",
      maskedEmail: "s***@example.net",
    });
  const cancel = vi
    .spyOn(emailApi, "cancel")
    .mockResolvedValue({ accepted: true });
  render(
    <AccountEmail
      status="UNBOUND"
      maskedEmail={null}
      available
      newDevice={null}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "绑定邮箱" }));
  fireEvent.change(screen.getByLabelText("新邮箱"), {
    target: { value: "sales@example.net" },
  });
  fireEvent.click(screen.getByRole("button", { name: "发送验证码" }));
  await screen.findByLabelText("邮箱验证码");
  fireEvent.click(screen.getByRole("button", { name: /取 *消/ }));
  await waitFor(() => expect(cancel).toHaveBeenCalledWith("temporary"));
  await waitFor(() => expect(screen.queryByLabelText("邮箱验证码")).toBeNull());
  send.mockRestore();
  cancel.mockRestore();
});

it("brings back a sent code after the form was closed by a reload", async () => {
  const send = vi
    .spyOn(emailApi, "challenge")
    .mockResolvedValue({ challengeId: "kept", maskedEmail: "n***@example.net" });
  const view = render(
    <AccountEmail
      status="VERIFIED"
      maskedEmail="o***@example.net"
      available
      newDevice={true}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "换绑邮箱" }));
  expect(screen.getByText("当前 o***@example.net")).toBeVisible();
  fireEvent.change(screen.getByLabelText("新邮箱"), {
    target: { value: "new@example.net" },
  });
  fireEvent.change(screen.getByLabelText("当前密码"), {
    target: { value: "secret-1" },
  });
  fireEvent.click(screen.getByRole("button", { name: "发送验证码" }));
  await screen.findByLabelText("邮箱验证码");
  view.unmount();

  render(
    <AccountEmail
      status="VERIFIED"
      maskedEmail="o***@example.net"
      available
      newDevice={true}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "换绑邮箱" }));
  expect(screen.getByLabelText("邮箱验证码")).toBeVisible();
  expect(screen.getByLabelText("新邮箱")).toHaveValue("new@example.net");
  // The password is never kept, and the form says it has to be typed again.
  expect(screen.getByLabelText("当前密码")).toHaveValue("");
  expect(
    screen.getByText("验证码还在，刷新后需要重新输入当前密码"),
  ).toBeVisible();
  expect(screen.getByLabelText("当前密码")).toHaveFocus();
  expect(send).toHaveBeenCalledTimes(1);
  send.mockRestore();
});

it("names the new address once the change is verified", async () => {
  const send = vi
    .spyOn(emailApi, "challenge")
    .mockResolvedValue({ challengeId: "c1", maskedEmail: "n***@example.net" });
  const verify = vi
    .spyOn(emailApi, "verify")
    .mockResolvedValue({ accepted: true } as never);
  render(
    <AccountEmail
      status="VERIFIED"
      maskedEmail="o***@example.net"
      available
      newDevice={true}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "换绑邮箱" }));
  fireEvent.change(screen.getByLabelText("新邮箱"), {
    target: { value: "new@example.net" },
  });
  fireEvent.change(screen.getByLabelText("当前密码"), {
    target: { value: "secret-1" },
  });
  fireEvent.click(screen.getByRole("button", { name: "发送验证码" }));
  fireEvent.change(await screen.findByLabelText("邮箱验证码"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "完成验证" }));
  expect(
    await screen.findByText("邮箱已换成 new@example.net"),
  ).toBeVisible();
  expect(window.sessionStorage.getItem("crm:email-challenge")).toBeNull();
  send.mockRestore();
  verify.mockRestore();
});

it("says which sending limit was hit and waits as long as the server says", async () => {
  const send = vi.spyOn(emailApi, "challenge").mockRejectedValue({
    code: "RATE_LIMITED",
    message: "这个账号一天内最多发 10 次邮箱验证码，请 5 小时后再试。",
    requestId: "req",
    status: 429,
    retryAfterSeconds: 18_000,
  });
  render(
    <AccountEmail
      status="UNBOUND"
      maskedEmail={null}
      available
      newDevice={null}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "绑定邮箱" }));
  fireEvent.change(screen.getByLabelText("新邮箱"), {
    target: { value: "sales@example.net" },
  });
  fireEvent.click(screen.getByRole("button", { name: "发送验证码" }));
  expect(
    await screen.findByText(/这个账号一天内最多发 10 次邮箱验证码/),
  ).toBeVisible();
  // No code was sent in this flow, so none is promised.
  expect(screen.queryByText(/已经收到的验证码/)).toBeNull();
  expect(
    screen.getByRole("button", { name: "约 5 小时后可发送" }),
  ).toBeDisabled();
  send.mockRestore();
});
