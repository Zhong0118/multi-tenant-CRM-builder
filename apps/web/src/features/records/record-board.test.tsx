import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type {
  PublishedFieldView,
  RecordSummary,
  RuntimeObjectSchema,
} from "@/features/objects/object-types";
import { RecordBoard } from "./record-board";

const field = {
  fieldKey: "stage",
  label: "进度",
  type: "SINGLE_SELECT",
  access: "EDIT",
  config: {
    options: [
      { key: "new", label: "待跟进" },
      { key: "signed", label: "已签约" },
      { key: "past", label: "旧阶段", status: "INACTIVE" },
    ],
  },
} as PublishedFieldView;

function boardProps() {
  return {
    schema: { fields: [field] } as RuntimeObjectSchema,
    field,
    groups: [
      { key: "signed", count: 9 },
      { key: "new", count: 3 },
      { key: "past", count: 1 },
      { key: "retired", count: 1 },
      { key: null, count: 1 },
    ],
    rows: [
      { id: "1", title: "北星", values: { stage: "new" } },
      { id: "2", title: "南山", values: {} },
      { id: "3", title: "不可见", values: { stage: "new" }, fieldAccess: {} },
    ] as RecordSummary[],
    selected: undefined,
    onSelect: vi.fn(),
    renderRecord: (row: RecordSummary) => row.title,
    loading: false,
  };
}

it("uses published order, server counts and permitted row values, including the empty bucket", () => {
  const props = boardProps();
  const { rerender } = render(<RecordBoard {...props} />);
  expect(
    screen
      .getAllByRole("region")
      .slice(1)
      .map((s) => s.getAttribute("aria-label")),
  ).toEqual(["待跟进", "已签约", "旧阶段", "历史选项 · retired", "未填写"]);
  expect(screen.getByText("已停用")).toBeInTheDocument();
  expect(screen.getByText("本页 1 条")).toBeInTheDocument();
  expect(screen.queryByText("不可见")).toBeNull();
  fireEvent.click(screen.getByText("查看该组 9 条记录"));
  expect(props.onSelect).toHaveBeenCalledWith("signed");
  fireEvent.click(screen.getByText("未填写"));
  expect(props.onSelect).toHaveBeenCalledWith("");
  rerender(<RecordBoard {...props} selected="" />);
  expect(screen.queryByText("北星")).toBeNull();
  fireEvent.click(screen.getByText("全部分组"));
  expect(props.onSelect).toHaveBeenLastCalledWith(undefined);
});

it("keeps the selected historic column visible when filters remove its last match", () => {
  const props = boardProps();
  render(<RecordBoard {...props} groups={[]} rows={[]} selected="retired" />);
  expect(screen.getByText("历史选项 · retired")).toBeInTheDocument();
  expect(screen.getByText("暂无记录")).toBeInTheDocument();
  fireEvent.click(screen.getByText("全部分组"));
  expect(props.onSelect).toHaveBeenCalledWith(undefined);
});

it("collapses groups locally and drills into another group from the sidebar", () => {
  const props = boardProps();
  render(<RecordBoard {...props} />);
  fireEvent.click(screen.getByText("分组列表"));
  fireEvent.click(screen.getByRole("button", { name: "收起待跟进" }));
  expect(screen.queryByText("北星")).toBeNull();
  expect(props.onSelect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("分组导航"));
  expect(screen.getByText("北星")).toBeInTheDocument();
  fireEvent.click(screen.getByText("已签约"));
  expect(props.onSelect).toHaveBeenCalledWith("signed");
});
