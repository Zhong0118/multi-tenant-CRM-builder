import { execFile } from 'node:child_process';
import sharp from 'sharp';
import { staticImage } from './attachment-thumbnail';
import { MAX_WORKSPACE_FILE_BYTES } from './attachment-policy';
import type { DocumentParserAdapter, DocumentResult } from './document-parser';
import { sendInput } from './file-text';

export const visionRevision = 'vision-1';
const maxBytes = 1024 * 1024;

function poppler(
  tool: 'pdfinfo' | 'pdftoppm',
  args: string[],
  bytes: Buffer,
  signal: AbortSignal,
) {
  return new Promise<Buffer>((resolve, reject) => {
    signal.throwIfAborted();
    const child = execFile(
      tool,
      [...args, '-'],
      {
        cwd: '/',
        env: { PATH: process.env.PATH },
        killSignal: 'SIGKILL',
        timeout: 5000,
        encoding: 'buffer',
        maxBuffer: tool === 'pdfinfo' ? 65536 : maxBytes,
      },
      (error, out) => {
        if (!error) return resolve(out);
        if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
          return reject(new Error('OCR_SIZE'));
        reject(new Error(error.killed ? 'OCR_TIMEOUT' : 'OCR_INVALID_PDF'));
      },
    );
    sendInput(child, bytes, signal);
  });
}

async function render(
  filename: string,
  bytes: Buffer,
  page: number,
  signal: AbortSignal,
) {
  if (!bytes.length || bytes.length > MAX_WORKSPACE_FILE_BYTES)
    throw new Error('OCR_SIZE');
  if (!/\.pdf$/i.test(filename)) {
    const image = await staticImage(filename, bytes, true).catch(() => null);
    if (!image) throw new Error('OCR_INVALID_IMAGE');
    return { image, total: 1 };
  }
  const range = ['-f', String(page), '-l', String(page)];
  const info = (await poppler('pdfinfo', range, bytes, signal)).toString();
  const total = Number([...info.matchAll(/^Pages:\s+(\d+)\s*$/gm)].at(-1)?.[1]);
  if (total > 10) throw new Error('OCR_PAGE_LIMIT');
  const size = [
    ...info.matchAll(/^Page\s+\d+ size:\s+([\d.]+) x ([\d.]+) pts/gm),
  ].at(-1);
  if (!size || !total || page > total) throw new Error('OCR_INVALID_PDF');
  const edge = Math.min(
    1800,
    Math.ceil((Math.max(Number(size[1]), Number(size[2])) * 150) / 72),
  );
  if (!edge) throw new Error('OCR_INVALID_PDF');
  signal.throwIfAborted();
  const image = await poppler(
    'pdftoppm',
    [
      ...range,
      '-singlefile',
      '-r',
      '150',
      '-scale-to',
      String(edge),
      '-jpeg',
      '-jpegopt',
      'quality=85',
    ],
    bytes,
    signal,
  );
  // Verify the actual output before dispatch, including unusual PDF page boxes.
  const infoOut = await sharp(image, {
    limitInputPixels: 1800 * 1800,
  }).metadata();
  if (
    infoOut.format !== 'jpeg' ||
    Math.max(infoOut.width, infoOut.height) > 1800
  )
    throw new Error('OCR_INVALID_PDF');
  return { image, total };
}

// One adapter invocation is one page. The queue checkpoints only full pages.
export class VisionParser implements DocumentParserAdapter {
  total = 0;
  constructor(
    private readonly page: number,
    private readonly transcribe: (
      image: Buffer,
      total: number,
    ) => Promise<string>,
  ) {}

  async parse(
    filename: string,
    bytes: Buffer,
    signal: AbortSignal,
  ): Promise<DocumentResult> {
    const fields = { parserRevision: visionRevision, metadata: [] };
    let input;
    try {
      input = await render(filename, bytes, this.page, signal);
      if (!input.image.length || input.image.length > maxBytes)
        throw new Error('OCR_SIZE');
    } catch (error) {
      signal.throwIfAborted();
      return {
        ...fields,
        status: 'FAILED',
        text: null,
        error:
          error instanceof Error && /^OCR_[A-Z_]+$/.test(error.message)
            ? error.message
            : 'OCR_INVALID_PDF',
      };
    }
    signal.throwIfAborted();
    this.total = input.total;
    const text = (await this.transcribe(input.image, this.total))
      .replace(/\r\n?|\f/g, '\n')
      .trim();
    if (
      text.includes('\0') ||
      Buffer.byteLength(text) > 65536 ||
      Buffer.from(text).toString() !== text
    )
      return {
        ...fields,
        status: 'FAILED',
        text: null,
        error: 'OCR_INVALID_TEXT',
      };
    return { ...fields, status: 'READY', text, error: null };
  }
}
