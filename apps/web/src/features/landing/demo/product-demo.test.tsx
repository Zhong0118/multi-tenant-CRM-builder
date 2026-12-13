import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";

import { ProductDemo } from "./product-demo";

function open(label: RegExp) {
  const tab = screen.getByRole("tab", { name: label });
  fireEvent.click(tab);
  return tab;
}

function action(name: string | RegExp) {
  return screen.getByRole("button", { name });
}

it("reconciles the selected period with its source rows and returns to that period", () => {
  render(<ProductDemo />);
  open(/团队进展/);

  const metric = action(/查看明细/);
  expect(metric).toHaveTextContent("¥25,000");
  fireEvent.click(action("本周"));
  expect(metric).toHaveTextContent("¥77,600");
  fireEvent.click(metric);

  const rows = () =>
    within(screen.getByRole("list", { name: "商机明细" })).getAllByRole(
      "listitem",
    );
  expect(rows()).toHaveLength(4);
  expect(rows()[0]).toHaveTextContent(/南湖实验学校.*周航.*¥16,800/);
  expect(action(/返回团队进展/)).toHaveFocus();
  fireEvent.click(action(/返回团队进展/));
  expect(metric).toHaveFocus();
  expect(action("本周")).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByRole("list", { name: "商机明细" })).toBeNull();

  fireEvent.click(metric);
  for (const [period, count] of [
    ["今天", 2],
    ["本月", 6],
  ] as const) {
    fireEvent.click(action(period));
    expect(rows()).toHaveLength(count);
    const sum = rows().reduce(
      (total, row) =>
        total + Number(row.textContent?.split("¥")[1].replaceAll(",", "")),
      0,
    );
    expect(metric).toHaveTextContent("¥" + sum.toLocaleString("zh-CN"));
  }
  fireEvent.keyDown(action("本月"), { key: "Escape" });
  expect(metric).toHaveFocus();
  expect(action("本月")).toHaveAttribute("aria-pressed", "true");
});

it("takes the importer to the pool even after browsing another stage and keeps previous claims", () => {
  render(<ProductDemo />);
  const pool = open(/分配与领取/);
  fireEvent.click(action("领取 南湖实验学校"));
  fireEvent.click(action(/待联系/));
  open(/导入与整理/);
  fireEvent.click(action("检查数据"));
  expect(action("补填")).toHaveFocus();
  fireEvent.click(action("补填"));
  expect(action("导入 3 条")).toHaveFocus();
  fireEvent.click(action("导入 3 条"));
  fireEvent.click(action(/去线索公海看看/));
  expect(pool).toHaveFocus();
  expect(action(/线索池/)).toHaveAttribute("aria-pressed", "true");
  expect(action("领取 北岸物业服务中心")).toBeVisible();
  fireEvent.click(action(/待联系/));
  expect(action("登记联系：南湖实验学校")).toBeVisible();
});

it("makes changes to the task draft resettable, even before submission", () => {
  render(<ProductDemo />);
  const team = open(/团队进展/);
  fireEvent.click(action("安排任务"));
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "待审核" },
  });
  fireEvent.click(action("重置演示"));
  expect(team).toHaveFocus();
  expect(action("重置演示")).toBeDisabled();
  expect(action("安排任务")).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(action("安排任务"));
  expect(screen.getByRole("textbox")).toHaveValue("给城东社区医院发正式报价");
});

it("does not let a hidden notification panel take focus on Escape", () => {
  render(<ProductDemo />);
  open(/跟进与提醒/);
  fireEvent.click(action(/消息/));
  open(/团队进展/);
  const metric = action(/查看明细/);
  fireEvent.click(metric);
  fireEvent.keyDown(metric, { key: "Escape" });
  expect(metric).toHaveFocus();
});

it("keeps keyboard focus in the claim and contact flow", () => {
  render(<ProductDemo />);
  open(/分配与领取/);
  fireEvent.click(action("领取 南湖实验学校"));
  const pending = action(/待联系/);
  expect(pending).toHaveFocus();
  fireEvent.click(pending);
  const contact = action("登记联系：南湖实验学校");
  fireEvent.click(contact);
  const missed = action("电话 · 未接通");
  missed.focus();
  fireEvent.keyDown(missed, { key: "Escape" });
  expect(contact).toHaveFocus();
  expect(contact).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(contact);
  fireEvent.click(missed);
  expect(contact).toHaveFocus();
  fireEvent.click(contact);
  fireEvent.click(action("电话 · 已接通"));
  expect(action(/跟进中/)).toHaveFocus();
  fireEvent.click(action(/跟进中/));
  fireEvent.click(action("明天回访：南湖实验学校"));
  expect(action("完成：南湖实验学校 回访采购需求")).toBeVisible();
});

it("carries tomorrow's follow-up into the report without including next week", () => {
  render(<ProductDemo />);
  open(/跟进与提醒/);
  clickTask("完成：南湖实验学校 确认报价单", "明天");
  clickTask("完成：城东社区医院 回访样品意见", "下周一");
  open(/今日建议与日报/);
  fireEvent.click(action("AI 起草日报"));
  expect(screen.getByLabelText("明日安排")).toHaveValue(
    "南湖实验学校 · 再次跟进",
  );
  fireEvent.click(action("保存日报"));
  fireEvent.click(action("到团队查看日报"));
  expect(screen.getByRole("tab", { selected: true })).toHaveAccessibleName(
    "团队进展",
  );
  expect(action("收起日报")).toHaveAttribute("aria-expanded", "true");
  expect(
    within(screen.getByRole("tabpanel")).getByText("南湖实验学校 · 再次跟进"),
  ).toBeVisible();

  function clickTask(label: string, when: string) {
    fireEvent.click(action(label));
    fireEvent.click(action(when));
  }
});
