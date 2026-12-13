import { render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";

import { AuthShell } from "./auth-shell";

it("keeps the account step separate from a labelled example and offers one way home", () => {
  render(
    <AuthShell title="登录" footer={<a href="/register">创建账号</a>}>
      <button>登录</button>
    </AuthShell>,
  );
  expect(screen.getByRole("link", { name: "百杰 CRM 首页" })).toHaveAttribute(
    "href",
    "/",
  );
  const example = screen.getByRole("region", { name: "产品介绍" });
  expect(
    within(example).getByRole("img", { name: /工作台示例/ }),
  ).toBeVisible();
  expect(within(example).queryByRole("button")).toBeNull();
  const form = within(screen.getByRole("region", { name: "登录" }));
  expect(form.getByRole("heading", { level: 1 })).toHaveTextContent("登录");
  expect(form.getByRole("button", { name: "登录" })).toBeVisible();
  expect(form.getByRole("link", { name: "创建账号" })).toHaveAttribute(
    "href",
    "/register",
  );
  expect(screen.getByRole("group", { name: "网站备案" })).toBeVisible();
});
