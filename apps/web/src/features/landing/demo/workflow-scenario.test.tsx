import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { WorkflowScenario } from "./workflow-scenario";

it("only creates a related contract and follow-up after approval", () => {
  const schedule = vi.fn();
  const open = vi.fn();
  render(
    <WorkflowScenario
      onSchedule={schedule}
      onOpenFollowUps={open}
      onTouch={vi.fn()}
    />,
  );
  const click = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));

  expect(screen.getByRole("table")).toHaveTextContent("¥16,800");
  click("退回补充");
  expect(screen.queryByRole("button", { name: "通过并生成合同" })).toBeNull();
  click("模拟周航补充并重提");
  expect(schedule).not.toHaveBeenCalled();
  click("通过并生成合同");
  expect(screen.getByRole("status")).toHaveFocus();
  expect(screen.getByRole("status")).toHaveTextContent(
    "已为南湖实验学校生成 1 份关联合同",
  );
  expect(schedule).toHaveBeenCalledExactlyOnceWith({
    record: "南湖实验学校",
    what: "核对合同条款",
    when: "明天 10:00",
    tomorrow: true,
    bucket: "week",
  });
  expect(screen.queryByRole("button", { name: "通过并生成合同" })).toBeNull();
  click("查看跟进与提醒");
  expect(open).toHaveBeenCalledOnce();
});
