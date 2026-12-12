import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { AiScenario } from "./ai-scenario";
import { INITIAL_TASKS } from "./demo-data";

afterEach(() => {
  vi.unstubAllGlobals();
});

function exampleButton(name: string) {
  return screen.getByRole("button", { name });
}

function showExample() {
  const onTouch = vi.fn();
  const onSchedule = vi.fn();
  render(
    <AiScenario
      tasks={INITIAL_TASKS}
      onSchedule={onSchedule}
      onOpenFollowUps={vi.fn()}
      onTouch={onTouch}
    />,
  );
  return { onTouch, onSchedule };
}

it("opens on the actor’s readable follow-ups without making reset available", () => {
  const { onTouch } = showExample();

  const today = exampleButton("我今天要跟进什么？");
  expect(today).toHaveAttribute("aria-pressed", "true");
  expect(
    screen.getByText(/无需登录.*不调用模型.*不写入真实记录.*需.*开通/),
  ).toBeVisible();
  expect(screen.getByText(/来源.*我的跟进.*有权查看/)).toBeVisible();
  const rows = within(
    screen.getByRole("list", { name: "我的跟进" }),
  ).getAllByRole("listitem");
  expect(rows).toHaveLength(3);
  expect(rows[0]).toHaveTextContent(/逾期 2 天.*滨江职业学校.*补发合同盖章页/);
  expect(rows[1]).toHaveTextContent(/16:00.*南湖实验学校.*确认报价单/);
  fireEvent.click(today);
  expect(onTouch).not.toHaveBeenCalled();
});

it("previews the original conversation alongside a note and a suggested follow-up", () => {
  const { onSchedule } = showExample();
  fireEvent.click(exampleButton("帮我整理这段沟通"));

  expect(screen.getByText(/王老师.*下周一上午十点/)).toBeVisible();
  expect(screen.getByText("沟通草稿")).toBeVisible();
  expect(screen.getByText("仅预览")).toBeVisible();
  expect(screen.getByText(/下周一 10:00.*上门送样/)).toBeVisible();
  expect(screen.queryByText("确认执行")).toBeNull();
  expect(onSchedule).not.toHaveBeenCalled();
});

it.each([
  ["确认执行", "模拟确认完成"],
  ["拒绝", "已拒绝"],
])(
  "keeps a %s decision final until reset without contacting an API",
  (action, outcome) => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const { onSchedule } = showExample();
    const proposal = exampleButton(
      "南湖实验学校报价确认后，帮我约下周一上门送样",
    );
    fireEvent.click(proposal);
    fireEvent.click(exampleButton(action));
    expect(screen.getByRole("status")).toHaveFocus();
    fireEvent.click(proposal);
    fireEvent.click(exampleButton("我今天要跟进什么？"));
    proposal.focus();
    fireEvent.click(proposal);

    expect(proposal).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent(outcome);
    expect(screen.getByText(/不会联系客户/)).toBeVisible();
    expect(screen.queryByText("确认执行")).toBeNull();
    expect(screen.queryByRole("button", { name: "拒绝" })).toBeNull();
    expect(onSchedule).toHaveBeenCalledTimes(action === "确认执行" ? 1 : 0);
    expect(fetch).not.toHaveBeenCalled();
  },
);
