import { strToU8, zipSync } from "fflate";
import { expect, it } from "vitest";
import { utils, write } from "xlsx";
import { boundedOffice, csvSheet, workbook } from "./preview-data";

it("bounds preview data and displays cached values without running formulas", async () => {
  const book = utils.book_new();
  const sheet = utils.aoa_to_sheet([["刊期", "页数"]]);
  sheet.B2 = { t: "n", f: "1+2", v: 3 };
  sheet["!ref"] = "A1:AE502";
  utils.book_append_sheet(book, sheet, "排期");
  const bytes = new Uint8Array(
    write(book, { type: "array", bookType: "xlsx" }),
  );
  const {
    sheets: [result],
  } = await workbook(boundedOffice(bytes, "xlsx"));
  expect(result.name).toBe("排期");
  expect(result.clipped).toBe(true);
  expect(result.rows.length).toBeLessThanOrEqual(500);
  expect(result.rows[1]).toHaveLength(30);
  expect(result.rows[1][1]).toBe("3");
  expect(csvSheet(strToU8('甲,"A,B",=1+2')).rows).toEqual([
    ["甲", "A,B", "=1+2"],
  ]);
});

it("rejects mislabeled packages and oversized slide sets before rendering", () => {
  const entries: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8("<Types/>"),
    "ppt/presentation.xml": strToU8("<p/>"),
  };
  expect(() => boundedOffice(zipSync(entries), "docx")).toThrow();
  for (let i = 1; i <= 101; i++)
    entries["ppt/slides/slide" + i + ".xml"] = strToU8("<p/>");
  expect(() => boundedOffice(zipSync(entries), "pptx")).toThrow();
});
