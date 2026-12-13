import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { DesignScenario } from "./design-scenario";

it("applies field permissions only on publication and keeps the employee's value when hidden", () => {
  const onTouch = vi.fn();
  render(<DesignScenario onTouch={onTouch} />);
  const form = within(screen.getByRole("group", { name: "员工表单" }));
  const name = screen.getByLabelText("字段名称");
  const publish = screen.getByRole("button", { name: "模拟发布" });
  fireEvent.change(name, { target: { value: "客户名称" } });
  expect(publish).toBeDisabled();
  fireEvent.change(name, { target: { value: "送样地址" } });
  expect(onTouch).toHaveBeenCalled();
  expect(form.queryByRole("textbox")).toBeNull();
  fireEvent.click(publish);
  expect(screen.getByLabelText("字段类型")).toBeDisabled();
  const field = form.getByLabelText("送样地址");
  fireEvent.change(field, { target: { value: "南门" } });
  fireEvent.click(screen.getByRole("button", { name: "隐藏" }));
  expect(field).toHaveValue("南门");
  expect(field).not.toHaveAttribute("readonly");
  fireEvent.click(publish);
  expect(form.queryByLabelText("送样地址")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "只读" }));
  fireEvent.click(publish);
  expect(form.getByLabelText("送样地址")).toHaveAttribute("readonly");
  expect(form.getByLabelText("送样地址")).toHaveValue("南门");
  expect(publish).toBeDisabled();
});
