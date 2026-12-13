import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { TABLE_BUILDER_EXAMPLES } from "@/features/table-builder/builder-examples";
import { BuilderPreview } from "./builder-preview";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("opens with a rental plan and explains the review step before publication", () => {
  render(<BuilderPreview />);
  expect(screen.getByText("预设示例")).toBeVisible();
  expect(screen.getByText(/草稿.*员工权限.*发布/)).toBeVisible();
  expect(
    screen.getByRole("button", { name: "设备租赁", pressed: true }),
  ).toBeVisible();
  const plan = within(screen.getByRole("table", { name: "设备租赁建表示例" }));
  expect(plan.getByText("设备型号")).toBeVisible();
  expect(plan.getByText("回款金额")).toBeVisible();
});

it("keeps each plan aligned with the builder prompt without calling the model", () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  render(<BuilderPreview />);
  for (const { label, description } of TABLE_BUILDER_EXAMPLES) {
    const button = screen.getByRole("button", { name: label });
    button.focus();
    fireEvent.click(button);

    expect(button).toHaveFocus();
    expect(screen.getAllByRole("button", { pressed: true })).toEqual([button]);
    expect(screen.getByText(description)).toBeVisible();
    const plan = within(
      screen.getByRole("table", { name: label + "建表示例" }),
    );
    const tables = plan.getAllByRole("rowheader");
    expect(tables).toHaveLength(4);
    for (const table of tables) {
      expect(description).toContain(table.textContent);
    }
  }
  expect(fetch).not.toHaveBeenCalled();
});
