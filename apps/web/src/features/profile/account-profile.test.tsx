import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { AccountProfile } from "./account-profile";
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
it("saves jobs independently and preserves input on failed account edits", async () => {
  const api = {
    name: vi
      .fn()
      .mockRejectedValueOnce({
        message: "请重试",
        status: 503,
        requestId: "r",
        code: "BUSY",
      })
      .mockResolvedValue({}),
    title: vi.fn().mockResolvedValue({}),
  };
  const memberships = ["甲公司", "乙公司"].map((tenantName, i) => ({
    memberId: String(i),
    tenantId: String(i),
    tenantCode: String(i),
    tenantName,
    role: "EMPLOYEE" as const,
    memberDisplayName: null,
    displayName: "李明",
    jobTitle: null,
    employeeNo: null,
  }));
  render(
    <AccountProfile
      accountId="current"
      name="李明"
      avatarUrl={null}
      memberships={memberships}
      api={api}
    />,
  );
  fireEvent.change(screen.getByLabelText("甲公司职位"), {
    target: { value: "  销售  " },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存甲公司职位" }));
  await waitFor(() => expect(api.title).toHaveBeenCalledWith("0", "销售"));
  expect(screen.getByLabelText("乙公司职位")).toHaveValue("");
  const name = screen.getByLabelText("账号姓名");
  fireEvent.change(name, { target: { value: "  " } });
  expect(name).toHaveAccessibleDescription("请输入账号姓名");
  fireEvent.keyDown(name, { key: "Escape" });
  expect(name).toHaveValue("李明");
  expect(api.name).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("账号姓名"), {
    target: { value: "李华" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存账号姓名" }));
  await screen.findByText("请重试");
  expect(screen.getByLabelText("账号姓名")).toHaveValue("李华");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "保存账号姓名" }),
    ).not.toHaveClass("ant-btn-loading"),
  );
  fireEvent.click(screen.getByRole("button", { name: "保存账号姓名" }));
  await waitFor(() => expect(api.name).toHaveBeenCalledTimes(2));
});

it("keeps a value that could not be saved after a sign-out and fills it back after login", async () => {
  const api = {
    name: vi.fn(),
    title: vi.fn().mockRejectedValue({
      message: "请先登录。",
      status: 401,
      requestId: "r",
      code: "AUTH_REQUIRED",
    }),
  };
  const memberships = [
    {
      memberId: "0",
      tenantId: "0",
      tenantCode: "0",
      tenantName: "甲公司",
      role: "EMPLOYEE" as const,
      memberDisplayName: null,
      displayName: "李明",
      jobTitle: null,
      employeeNo: null,
    },
  ];
  const view = render(
    <AccountProfile
      accountId="current"
      name="李明"
      avatarUrl={null}
      memberships={memberships}
      api={api}
    />,
  );
  fireEvent.change(screen.getByLabelText("甲公司职位"), {
    target: { value: "华东区销售经理" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存甲公司职位" }));
  expect(
    await screen.findByText(/这台设备已退出登录，修改还没保存。/),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "重新登录" })).toHaveAttribute(
    "href",
    expect.stringContaining("reason=signed-out"),
  );
  view.unmount();
  // A different person or a different membership with the same display
  // label cannot recover the original user's unsaved job title.
  for (const [accountId, memberId] of [
    ["someone-else", "0"],
    ["current", "other"],
  ]) {
    const other = render(
      <AccountProfile
        accountId={accountId}
        name="李明"
        avatarUrl={null}
        memberships={[{ ...memberships[0], memberId }]}
        api={api}
      />,
    );
    expect(screen.getByLabelText("甲公司职位")).toHaveValue("");
    other.unmount();
  }
  // Back after signing in: the value is filled in, ready to save.
  render(
    <AccountProfile
      accountId="current"
      name="李明"
      avatarUrl={null}
      memberships={memberships}
      api={api}
    />,
  );
  await waitFor(() =>
    expect(screen.getByLabelText("甲公司职位")).toHaveValue("华东区销售经理"),
  );
  expect(
    screen.getByRole("button", { name: "保存甲公司职位" }),
  ).toBeInTheDocument();
});

it("reads the company number and display name in one line under the company", () => {
  const api = { name: vi.fn(), title: vi.fn() };
  const member = {
    memberId: "1",
    tenantId: "1",
    tenantCode: "1",
    tenantName: "甲公司",
    role: "TENANT_ADMIN" as const,
    displayName: "刘洋",
    jobTitle: null,
  };
  render(
    <AccountProfile
      accountId="current"
      name="刘洋"
      avatarUrl={null}
      memberships={[
        { ...member, memberDisplayName: null, employeeNo: "ADM002" },
        {
          ...member,
          memberId: "2",
          tenantName: "乙公司",
          memberDisplayName: "小刘",
          employeeNo: null,
        },
      ]}
      api={api}
    />,
  );
  expect(screen.getByText("工号 ADM002 · 显示为 刘洋")).toBeInTheDocument();
  expect(screen.getByText("显示为 小刘")).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /职位只在对应公司内显示/ }),
  ).toBeInTheDocument();
});
