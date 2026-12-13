import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { SalesAiScenario } from "./sales-ai-scenario";

it("filters only the rep's opportunities and keeps edits with their customer", () => {
  const onTouch = vi.fn();
  render(<SalesAiScenario onTouch={onTouch} />);
  const click = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));

  expect(screen.getByText("青禾幼儿园")).toBeVisible();
  expect(screen.queryByText("滨江职业学校")).toBeNull();
  expect(onTouch).not.toHaveBeenCalled();
  click("应用筛选");
  expect(screen.queryByText("青禾幼儿园")).toBeNull();
  expect(screen.queryByText("滨江职业学校")).toBeNull();
  click("帮我写 启明设计事务所");
  const message = screen.getByRole("textbox");
  expect(message).toHaveFocus();
  expect(screen.getByDisplayValue(/会议桌/)).toBe(message);
  fireEvent.change(message, { target: { value: "明天方便上门量尺吗？" } });
  click("帮我写 南湖实验学校");
  expect(screen.getByDisplayValue(/教室桌椅/)).toBeVisible();
  click("帮我写 启明设计事务所");
  expect(screen.getByRole("textbox")).toHaveValue("明天方便上门量尺吗？");
  click("找出 6 月 26 日预计成交的商机");
  expect(screen.queryByRole("textbox")).toBeNull();
  click("应用筛选");
  expect(screen.queryByText("启明设计事务所")).toBeNull();
  expect(screen.getByText("南湖实验学校")).toBeVisible();
  expect(onTouch).toHaveBeenCalled();
});
