import {
  boundedOffice,
  csvSheet,
  workbook,
  type OfficeFormat,
} from "./preview-data";

self.onmessage = async ({
  data,
}: MessageEvent<{ bytes: Uint8Array; format: OfficeFormat | "csv" }>) => {
  try {
    if (data.format === "csv") {
      postMessage({ sheets: [csvSheet(data.bytes)] });
      return;
    }
    const bytes = boundedOffice(data.bytes, data.format);
    if (data.format === "xlsx") postMessage(await workbook(bytes));
    else postMessage({ bytes }, { transfer: [bytes.buffer] });
  } catch {
    postMessage(null);
  }
};
