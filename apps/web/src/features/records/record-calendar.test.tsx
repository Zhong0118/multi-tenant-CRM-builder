import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type {
  PublishedFieldView,
  RecordSummary,
  RuntimeObjectSchema,
} from "@/features/objects/object-types";
import { RecordCalendar } from "./record-calendar";

function calendarProps(type: "DATE" | "DATETIME") {
  const field = {
    fieldKey: "visit",
    label: "约访",
    type,
    access: "READ_ONLY",
  } as PublishedFieldView;
  const values = {
    visit: type === "DATE" ? "2028-02-29" : "2028-02-28T16:30:00Z",
  };
  const row: RecordSummary = {
    id: "1",
    title: "春山",
    values,
    recordNo: "1",
    version: 1,
    inPublicPool: false,
    ownershipExpiresAt: null,
    createdAt: "2028-02-01T00:00:00Z",
    updatedAt: "2028-02-01T00:00:00Z",
  };
  return {
    field,
    schema: { fields: [field] } as RuntimeObjectSchema,
    timeZone: type === "DATE" ? "America/Los_Angeles" : "Asia/Shanghai",
    month: "2028-02",
    rows: [
      row,
      { ...row, id: "2", recordNo: "2", title: "无权查看", fieldAccess: {} },
    ],
    groups: [
      { key: "2028-02-29", count: 1 },
      { key: "2028-02-28", count: 4 },
    ],
    selected: undefined,
    onSelect: vi.fn(),
    onMonth: vi.fn(),
    renderRecord: (row: RecordSummary) => (
      <a href={"/" + row.id}>{row.title}</a>
    ),
    loading: false,
  };
}

it("uses company midnight for timed events and lets a day outside this page open its own results", () => {
  const props = calendarProps("DATETIME");
  render(<RecordCalendar {...props} />);
  expect(
    screen.getByLabelText("2028-02-29，1 条").parentElement,
  ).toHaveTextContent("00:30春山");
  expect(screen.queryByText("无权查看")).toBeNull();
  fireEvent.click(screen.getByLabelText("2028-02-28，4 条"));
  expect(props.onSelect).toHaveBeenCalledWith("2028-02-28");
  fireEvent.click(screen.getByLabelText("下个月"));
  expect(props.onMonth).toHaveBeenCalledWith("2028-03");
});

it("preserves date-only days across layouts and clears day focus", () => {
  const props = calendarProps("DATE");
  const { rerender } = render(<RecordCalendar {...props} />);
  expect(
    screen.getByLabelText("2028-02-29，1 条").parentElement,
  ).toHaveTextContent("春山");
  fireEvent.click(screen.getByText("周历"));
  expect(screen.getByRole("link", { name: "春山" })).toBeInTheDocument();
  fireEvent.click(screen.getByText("日程"));
  fireEvent.click(screen.getByText("只看当天"));
  expect(props.onSelect).toHaveBeenCalledWith("2028-02-29");
  rerender(<RecordCalendar {...props} selected="2028-02-29" />);
  expect(screen.queryByText("查看全部")).toBeNull();
  fireEvent.click(screen.getByText("取消选日"));
  expect(props.onSelect).toHaveBeenLastCalledWith(undefined);
});
