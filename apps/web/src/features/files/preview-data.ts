import { unzipSync, zipSync } from "fflate";
import { parseCsvRows } from "@/lib/csv";

export type OfficeFormat = "docx" | "pptx" | "xlsx";
export type Sheet = {
  name: string;
  rows: string[][];
  clipped: boolean;
};

const maxRows = 500;
const maxColumns = 30;
const maxSheets = 10;

// Hand downstream parsers only the entries we actually inspected. In
// particular never let another ZIP reader reinterpret unchecked sizes.
export function boundedOffice(bytes: Uint8Array, format: OfficeFormat) {
  const names = new Set<string>();
  let expanded = 0;
  let slides = 0;
  const entries = unzipSync(bytes, {
    filter({ name, compression, originalSize, size }) {
      expanded += originalSize;
      if (/^ppt\/slides\/slide\d+\.xml$/i.test(name)) slides++;
      if (
        names.size >= 1500 ||
        slides > 100 ||
        expanded > 32 * 1024 * 1024 ||
        originalSize > 12 * 1024 * 1024 ||
        (compression === 0 && originalSize !== size) ||
        names.has(name) ||
        /(^|[\\/])(\.\.|__proto__)([\\/]|$)|^[/\\]|vbaProject\.bin$/i.test(name)
      )
        throw new Error("文档过大或不支持此内容");
      names.add(name);
      return !name.endsWith("/");
    },
  });
  const main = {
    docx: "word/document.xml",
    pptx: "ppt/presentation.xml",
    xlsx: "xl/workbook.xml",
  };
  if (!entries[main[format]] || !entries["[Content_Types].xml"])
    throw new Error("文件格式不匹配");
  return zipSync(entries, { level: 0 });
}

export function csvSheet(bytes: Uint8Array): Sheet {
  const rows: string[][] = [];
  let clipped = false;
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  for (const { cells } of parseCsvRows(text)) {
    if (rows.length === maxRows) {
      clipped = true;
      break;
    }
    if (cells.length > maxColumns) clipped = true;
    rows.push(cells.slice(0, maxColumns));
  }
  return { name: "CSV", rows, clipped };
}

export async function workbook(bytes: Uint8Array) {
  const { read, utils } = await import("xlsx");
  const book = read(bytes, {
    type: "array",
    sheets: Array.from({ length: maxSheets }, (_, i) => i),
    sheetRows: maxRows + 1,
    cellHTML: false,
    cellFormula: false,
  });
  // A small shared-string table may expand into many copies on postMessage.
  let textLength = 0;
  const sheets = book.SheetNames.slice(0, maxSheets).map((name) => {
    const ws = book.Sheets[name];
    const rows: string[][] = [];
    let clipped = false;
    if (ws?.["!ref"]) {
      const { e } = utils.decode_range(ws["!fullref"] ?? ws["!ref"]);
      clipped = e.r >= maxRows || e.c >= maxColumns;
      for (let r = 0; r <= Math.min(e.r, maxRows - 1); r++) {
        const row: string[] = [];
        for (let c = 0; c <= Math.min(e.c, maxColumns - 1); c++) {
          const cell = ws[utils.encode_cell({ r, c })];
          const text = cell ? utils.format_cell(cell) : "";
          textLength += text.length;
          if (textLength > 2_000_000) throw new Error("工作簿内容过大");
          row.push(text);
        }
        rows.push(row);
      }
    }
    return { name, rows, clipped };
  });
  if (!sheets.length) throw new Error("无法读取工作簿");
  return { sheets, moreSheets: book.SheetNames.length > maxSheets };
}
