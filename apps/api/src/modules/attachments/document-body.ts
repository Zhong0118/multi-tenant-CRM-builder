import { DocumentError } from './office-package';

export type Location = {
  sheet?: string;
  row?: number;
  headerRow?: number;
  slide?: number;
  table?: number;
};
export type Block = Location & { start: number; end: number; title?: boolean };

export class DocumentBody {
  private parts: string[] = [];
  private blocks: Block[] = [];
  private points = 0;
  private bytes = 0;
  private metadataBytes = 2;

  add(value: string, location: Omit<Block, 'start' | 'end'> = {}) {
    const text = value.replace(/\r\n?|\f/g, '\n').trim();
    if (!text) return;
    if (text.includes('\0') || Buffer.from(text).toString() !== text)
      throw new DocumentError('正文包含无效字符。');
    const start = this.points + (this.points ? 1 : 0);
    this.bytes += Buffer.byteLength(text) + (this.points ? 1 : 0);
    if (this.bytes > 1048576)
      throw new DocumentError('正文超过 1 MiB，请拆分后上传。');
    this.points = start + Array.from(text).length;
    const block = { start, end: this.points, ...location };
    // Include jsonb's spaces after separators in the on-disk bound.
    this.metadataBytes +=
      Buffer.byteLength(JSON.stringify(block)) +
      2 * Object.keys(block).length +
      1;
    if (this.metadataBytes > 524288)
      throw new DocumentError('文档结构超过 512 KiB，请拆分后上传。');
    this.parts.push(text);
    this.blocks.push(block);
  }

  result() {
    if (!this.points) throw new DocumentError('文件中没有可读取的正文。');
    return {
      status: 'READY',
      text: this.parts.join('\n'),
      metadata: this.blocks,
      error: null,
    };
  }
}
