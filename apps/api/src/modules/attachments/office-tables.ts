import { Readable } from 'node:stream';
import { parse } from 'csv-parse';
import * as XLSX from 'xlsx';
import type { DocumentBody } from './document-body';
import { DocumentError } from './office-package';

function bounds(rows: number, columns: number) {
  if (rows > 500 || columns > 30)
    throw new DocumentError('每张表最多 500 行、30 列。');
}

export async function csv(bytes: Buffer, body: DocumentBody) {
  function* input() {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    try {
      for (let i = 0; i < bytes.length; i += 16384)
        yield decoder.decode(bytes.subarray(i, i + 16384), { stream: true });
      yield decoder.decode();
    } catch {
      throw new DocumentError('请上传 UTF-8 编码的 CSV。');
    }
  }
  const parser = parse({
    info: true,
    relax_column_count: true,
    max_record_size: 65536,
  });
  const stream = Readable.from(input());
  stream.on('error', (error) => parser.destroy(error)).pipe(parser);
  let row = 0,
    previous = 0,
    headerRow = 0;
  try {
    for await (const result of parser) {
      const { record, info } = result as {
        record: string[];
        info: { bytes: number };
      };
      if (info.bytes - previous > 65536)
        throw new DocumentError('CSV 单条记录超过 64 KiB。');
      previous = info.bytes;
      bounds(++row, record.length);
      const line = record.join('\t');
      if (line.trim()) body.add(line, { row, headerRow: (headerRow ||= row) });
    }
  } catch (error) {
    if (error instanceof DocumentError) throw error;
    throw new DocumentError('CSV 格式错误或单条记录超过 64 KiB。');
  } finally {
    stream.destroy();
  }
}

export function workbook(bytes: Buffer, body: DocumentBody) {
  const book = XLSX.read(bytes, {
    type: 'buffer',
    cellStyles: true,
    nodim: true,
    cellFormula: false,
    cellHTML: false,
    bookVBA: false,
    bookDeps: false,
  });
  if (book.SheetNames.length > 10)
    throw new DocumentError('Excel 超过 10 张工作表。');
  for (const [index, sheet] of book.SheetNames.entries()) {
    if (book.Workbook?.Sheets?.[index]?.Hidden) continue;
    const data = book.Sheets[sheet];
    if (!data['!ref']) continue;
    const range = XLSX.utils.decode_range(data['!ref']);
    bounds(range.e.r + 1, range.e.c + 1);
    let headerRow = 0;
    for (let r = 0; r <= range.e.r; r++) {
      if (data['!rows']?.[r]?.hidden) continue;
      const values: string[] = [];
      for (let c = 0; c <= range.e.c; c++) {
        if (data['!cols']?.[c]?.hidden) continue;
        const cell = data[XLSX.utils.encode_cell({ r, c })] as
          XLSX.CellObject | undefined;
        values.push(cell ? XLSX.utils.format_cell(cell) : '');
      }
      const line = values.join('\t');
      if (line.trim())
        body.add(line, { sheet, row: r + 1, headerRow: (headerRow ||= r + 1) });
    }
  }
}
