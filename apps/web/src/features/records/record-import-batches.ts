import type {
  RecordImportInput,
  RecordImportResult,
  RecordImportResultItem,
} from "./record-api";

export function summarizeImport(
  items: RecordImportResultItem[],
): RecordImportResult {
  return {
    items,
    created: items.filter((i) => i.status === "CREATED").length,
    failed: items.filter((i) => i.status === "FAILED").length,
    skipped: items.filter((i) => i.status === "SKIPPED").length,
  };
}

// Share one byte and row budget between preview, foreground writes and staging.
// An empty batch means the single row at start exceeds the per-row limit.
export function nextImportRows(input: RecordImportInput, start: number) {
  const encoder = new TextEncoder();
  const rows: RecordImportInput["rows"] = [];
  // Nest's default JSON body limit is 100 KiB. Leave room for envelope fields.
  let bytes = encoder.encode(JSON.stringify({ ...input, rows: [] })).length;
  for (const row of input.rows.slice(start, start + 100)) {
    const size = encoder.encode(JSON.stringify(row)).length + 1;
    if (size > 80 * 1024 || bytes + size > 90 * 1024) break;
    rows.push(row);
    bytes += size;
  }
  return rows;
}

export async function runImportBatches({
  input,
  request,
  onBatch,
  shouldStop,
}: {
  input: RecordImportInput;
  request: (input: RecordImportInput) => Promise<RecordImportResult>;
  onBatch: (result: RecordImportResult) => void;
  shouldStop: () => boolean;
}) {
  const seen = new Set<string>();
  for (let start = 0; start < input.rows.length && !shouldStop();) {
    const rows = nextImportRows(input, start);
    if (!rows.length) {
      onBatch(
        summarizeImport([
          {
            rowNumber: input.rows[start].rowNumber,
            status: "FAILED",
            error: {
              code: "RECORD_IMPORT_INVALID",
              message: "该行内容过长，请缩短单元格内容后重新导入。",
            },
          },
        ]),
      );
      start += 1;
      continue;
    }
    start += rows.length;
    const result = await request({ ...input, rows });
    if (
      result.items.length !== rows.length ||
      new Set(result.items.map((i) => i.rowNumber)).size !== rows.length ||
      result.items.some((i) => !rows.some((r) => r.rowNumber === i.rowNumber))
    )
      throw new Error("导入结果不完整，请重新检查后继续。");
    const items = [...result.items]
      .sort((a, b) => a.rowNumber - b.rowNumber)
      .map((item): RecordImportResultItem => {
        if (
          !input.dryRun ||
          !input.matchFields?.length ||
          item.status !== "READY" ||
          !item.matchKey
        )
          return item;
        if (seen.has(item.matchKey))
          return {
            rowNumber: item.rowNumber,
            status: "SKIPPED",
            reason: "文件内查重字段重复",
          };
        seen.add(item.matchKey);
        return item;
      });
    onBatch(summarizeImport(items));
  }
}
