import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";

import { ProductDemo } from "./product-demo";

function openTab(name: RegExp) {
  const tab = screen.getByRole("tab", { name });
  fireEvent.click(tab);
  return tab;
}

function click(name: string | RegExp) {
  fireEvent.click(screen.getByRole("button", { name }));
}

function panel() {
  return within(screen.getByRole("tabpanel"));
}

const proposal = /报价确认后，帮我约/;
const delivery = "完成：南湖实验学校 上门送样";

it("reports only open items due today or overdue, including after scheduling a later visit", () => {
  render(<ProductDemo />);
  openTab(/跟进与提醒/);
  click("完成：南湖实验学校 确认报价单");
  click("明天");
  openTab(/AI 问答/);
  expect(
    panel().getByText("今天有 1 条跟进到期，另有 1 条已逾期"),
  ).toBeVisible();
  expect(panel().getAllByRole("listitem")).toHaveLength(2);
  expect(panel().queryByText("确认报价单")).toBeNull();
  expect(panel().queryByText("再次跟进")).toBeNull();

  openTab(/跟进与提醒/);
  click("完成：滨江职业学校 补发合同盖章页");
  click("不安排");
  openTab(/AI 问答/);
  expect(panel().getAllByRole("listitem")).toHaveLength(1);
  expect(panel().queryByText("补发合同盖章页")).toBeNull();

  openTab(/跟进与提醒/);
  click("完成：城东社区医院 回访样品意见");
  click("不安排");
  openTab(/AI 问答/);
  expect(panel().queryByRole("list")).toBeNull();
  expect(panel().getByText("今天没有待处理的到期或逾期跟进")).toBeVisible();

  click("重置演示");
  expect(panel().getAllByRole("listitem")).toHaveLength(3);
  expect(panel().getByText("确认报价单")).toBeVisible();
});

it("creates just one upcoming follow-up on confirmation and opens its tab with focus", () => {
  render(<ProductDemo />);
  const work = openTab(/跟进与提醒/);
  const ai = openTab(/AI 问答/);
  click(proposal);
  fireEvent.click(work);
  expect(panel().queryByRole("button", { name: delivery })).toBeNull();

  fireEvent.click(ai);
  click("确认执行");
  expect(panel().getByRole("status")).toHaveFocus();
  click(proposal);
  click("查看跟进与提醒");
  expect(work).toHaveFocus();
  expect(panel().getByRole("heading", { name: "未来 7 天 2" })).toBeVisible();
  expect(panel().getByRole("button", { name: delivery })).toBeVisible();
  expect(panel().getByText("南湖实验学校 · 下周一 10:00")).toBeVisible();

  fireEvent.click(ai);
  click("我今天要跟进什么？");
  expect(panel().getAllByRole("listitem")).toHaveLength(3);
  expect(panel().queryByText("上门送样")).toBeNull();
  click("重置演示");
  click(proposal);
  expect(panel().getByRole("button", { name: "确认执行" })).toBeVisible();
  fireEvent.click(work);
  expect(panel().queryByRole("button", { name: delivery })).toBeNull();
});

it("leaves the workbench unchanged when a proposal is rejected", () => {
  render(<ProductDemo />);
  openTab(/AI 问答/);
  click(proposal);
  click("拒绝");
  expect(panel().getByRole("status")).toHaveTextContent("未创建跟进");
  expect(panel().queryByText("查看跟进与提醒")).toBeNull();
  openTab(/跟进与提醒/);
  expect(panel().getByRole("heading", { name: "未来 7 天 1" })).toBeVisible();
  expect(panel().queryByRole("button", { name: delivery })).toBeNull();
});
