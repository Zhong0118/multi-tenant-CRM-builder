import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { TablePreview } from "./table-preview";

describe("TablePreview", () => {
  it("previews a related contract from the selected employee's own opportunities", () => {
    render(<TablePreview />);
    const table = within(screen.getByRole("table", { name: "周航的跟单商机" }));
    expect(table.getAllByRole("radio")).toHaveLength(3);
    expect(table.queryByText("城东社区医院")).not.toBeInTheDocument();

    const preview = screen.getByRole("status");
    expect(preview).toHaveTextContent("南湖实验学校");
    expect(preview).toHaveTextContent("16,800");
    fireEvent.click(table.getByRole("radio", { name: "启明设计事务所" }));
    expect(preview).toHaveTextContent("启明设计事务所");
    expect(preview).toHaveTextContent("18,000");
    expect(preview).not.toHaveTextContent("16,800");
  });

  it("removes the amount and blocks the dependent rule until visibility is restored", () => {
    const { container } = render(<TablePreview />);
    const toggle = screen.getByRole("switch", { name: "员工可见预计金额" });
    const row = screen.getByRole("radio", { name: "青禾幼儿园" });
    fireEvent.click(row);
    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(
      screen.queryByRole("columnheader", { name: "预计金额" }),
    ).not.toBeInTheDocument();
    expect(container).not.toHaveTextContent(/6,000|16,800|18,000/);
    expect(screen.getByRole("status")).toHaveTextContent("无法预览合同");

    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(row).toBeChecked();
    expect(screen.getByRole("status")).toHaveTextContent("6,000");
  });
});
