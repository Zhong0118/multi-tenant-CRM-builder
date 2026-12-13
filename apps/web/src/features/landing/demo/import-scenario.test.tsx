import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { ImportScenario } from "./import-scenario";

it("keeps optional notes out of the import until the visitor adopts the mapping", () => {
  const onImported = vi.fn();
  render(
    <ImportScenario
      onTouch={vi.fn()}
      onOpenPool={vi.fn()}
      onImported={onImported}
    />,
  );
  const click = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));
  click("AI 帮我对列");
  expect(screen.getByText("→ 跳过此列")).toBeVisible();
  click("采用");
  expect(screen.getByText("→ 客户备注")).toBeVisible();
  click("还原");
  expect(screen.getByText("→ 跳过此列")).toBeVisible();
  click("AI 帮我对列");
  click("采用");
  click("检查数据");
  expect(onImported).not.toHaveBeenCalled();
  click("补填");
  click("导入 3 条");
  expect(onImported).toHaveBeenCalledWith([
    expect.objectContaining({ name: "启明设计事务所", note: "会议桌先看样品" }),
    expect.objectContaining({ name: "青禾幼儿园", note: "储物柜要圆角" }),
    expect.objectContaining({
      name: "北岸物业服务中心",
      note: "办公区需要量尺",
    }),
  ]);
  expect(screen.getByText(/3 条均含客户备注/)).toBeVisible();
});
