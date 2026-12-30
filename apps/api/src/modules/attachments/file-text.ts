import { execFile, type ChildProcess } from 'node:child_process';
import type { Block } from './document-body';
import { initialParseStatus } from './attachment-policy';

const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_PAGES = 200;
let activePdfReaders = 0;
export const fileTextEnabled = () => process.env.FILE_TEXT_ENABLED !== 'false';

export type Extracted =
  | { status: 'READY'; text: string; metadata?: Block[] | null; error: null }
  | { status: 'FAILED'; text: null; error: string }
  | { status: 'UNSUPPORTED' | 'PENDING'; text: null; error: null };
const failure = (error: string): Extracted => ({
  status: 'FAILED',
  text: null,
  error,
});
const tooLarge = () => failure('正文超过 1 MiB，请拆分后上传或下载原件。');

function normalize(text: string, pdf: boolean): Extracted {
  if (text.includes('\0')) return failure('正文包含无效字符，请检查文件编码。');
  text = text.replace(/\r\n?/g, '\n');
  if (pdf) {
    // Poppler terminates each page, including the last, with a form feed.
    text = text.replace(/\f$/, '');
    if (text.split('\f').length > MAX_PAGES)
      return failure('PDF 超过 200 页，请拆分后上传或下载原件。');
  } else text = text.replaceAll('\f', '\n');
  if (!text.trim())
    return failure(
      pdf ? '未发现文字层，请检查是否为扫描件。' : '文件中没有可读取的正文。',
    );
  return { status: 'READY', text, error: null };
}

export function sendInput(
  child: ChildProcess,
  bytes: Buffer,
  signal?: AbortSignal,
) {
  // execFile's timeout honors killSignal, but AbortSignal can use SIGTERM.
  const kill = () => {
    child.kill('SIGKILL');
  };
  signal?.addEventListener('abort', kill, { once: true });
  child.once('close', () => signal?.removeEventListener('abort', kill));
  if (signal?.aborted) kill();
  child.stdin?.on('error', () => {}).end(bytes);
}

function readPdf(bytes: Buffer, signal?: AbortSignal): Promise<Extracted> {
  return new Promise((resolve) => {
    // No shell, user-supplied path, temporary copy, or application credentials.
    const child = execFile(
      'pdftotext',
      ['-enc', 'UTF-8', '-l', String(MAX_PAGES + 1), '-', '-'],
      {
        env: { PATH: process.env.PATH },
        cwd: '/',
        timeout: 5000,
        killSignal: 'SIGKILL',
        maxBuffer: MAX_TEXT_BYTES,
        encoding: 'utf8',
      },
      (error, output) => {
        if (!error) return resolve(normalize(output, true));
        if (error.code === 'ENOENT')
          return resolve(failure('服务器未安装 PDF 解析工具，请联系管理员。'));
        if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
          return resolve(tooLarge());
        resolve(
          failure(
            error.killed
              ? 'PDF 解析超时，请拆分文件后重试。'
              : '无法读取 PDF，请检查文件是否损坏或加密。',
          ),
        );
      },
    );
    // The child can exit before it has consumed the entire input.
    sendInput(child, bytes, signal);
  });
}

function readOffice(
  format: string,
  bytes: Buffer,
  signal?: AbortSignal,
): Promise<Extracted> {
  const entry = require.resolve('./office-child');
  const loader = entry.endsWith('.ts')
    ? ['--require', require.resolve('ts-node/register/transpile-only')]
    : [];
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [...loader, '--max-old-space-size=192', entry, format],
      {
        env: {},
        timeout: 10000,
        killSignal: 'SIGKILL',
        maxBuffer: 8 * MAX_TEXT_BYTES,
        encoding: 'utf8',
      },
      (error, output) => {
        if (error?.killed) return resolve(failure('解析超时，请拆分后重试。'));
        if (!error) {
          try {
            return resolve(JSON.parse(output) as Extracted);
          } catch {
            /* Discard partial output. */
          }
        }
        resolve(failure('解析进程异常退出，请检查文件或拆分后重试。'));
      },
    );
    sendInput(child, bytes, signal);
  });
}

export async function extractFileText(
  filename: string,
  bytes: Buffer,
  signal?: AbortSignal,
): Promise<Extracted> {
  if (initialParseStatus(filename) === 'UNSUPPORTED')
    return { status: 'UNSUPPORTED', text: null, error: null };
  if (!fileTextEnabled()) return { status: 'PENDING', text: null, error: null };
  signal?.throwIfAborted();
  const office = /\.(docx|xlsx|pptx|csv)$/i.exec(filename);
  if (office) return readOffice(office[1].toLowerCase(), bytes, signal);
  if (/\.pdf$/i.test(filename)) {
    if (activePdfReaders >= 2) return failure('PDF 解析繁忙，请稍后重试。');
    activePdfReaders++;
    try {
      return await readPdf(bytes, signal);
    } catch {
      return failure('PDF 解析工具暂时不可用，请稍后重试。');
    } finally {
      activePdfReaders--;
    }
  }
  if (bytes.length > MAX_TEXT_BYTES) return tooLarge();
  try {
    return normalize(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      false,
    );
  } catch {
    return failure('请将文本转换为 UTF-8 后重新上传。');
  }
}
