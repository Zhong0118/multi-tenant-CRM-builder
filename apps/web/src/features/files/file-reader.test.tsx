import { render, screen } from "@testing-library/react";
import { it, expect } from "vitest";
import { FileReader, hitLocation } from "./file-reader";

const hit = {
  start: 3,
  end: 5,
  page: 1,
  paragraph: 2,
  heading: null,
  terms: ["合同"],
};

it("locates a workbook row after supplementary Unicode characters", () => {
  render(
    <FileReader
      version={{ filename: "报价.xlsx", versionNumber: 1 }}
      text={"𠮷📎\n合同金额"}
      keyword="合同"
      hit={{ ...hit, location: { sheet: "汇总", row: 12, headerRow: 1 } }}
    />,
  );
  expect(screen.getByText("汇总 · 第 12 行")).toBeInTheDocument();
  expect(screen.getByText("合同").tagName).toBe("MARK");
});

it("labels slide, table, section and CSV coordinates", () => {
  expect(
    hitLocation("a.pptx", { ...hit, location: { slide: 3, table: 1, row: 2 } }),
  ).toBe("第 3 张幻灯片 · 表 1 · 第 2 行");
  expect(hitLocation("a.docx", { ...hit, heading: "退款" })).toBe(
    "第 2 段起 · 退款",
  );
  expect(hitLocation("a.csv", { ...hit, location: { row: 2 } })).toBe(
    "第 2 行",
  );
});
