import { crc32 } from 'node:zlib';
import { fromBufferPromise } from 'yauzl';
import JSZip from 'jszip';

export class DocumentError extends Error {}
export type Parts = Map<string, Buffer>;
const MiB = 1024 * 1024;

export async function officeParts(bytes: Buffer, main: string) {
  if (bytes.length < 4 || bytes.readUInt32LE() !== 0x04034b50)
    throw new DocumentError('文件签名不符，请上传未加密的 Office 文件。');
  const zip = await fromBufferPromise(bytes, { strictFileNames: true });
  const names = new Set<string>();
  const parts: Parts = new Map();
  let total = 0;
  try {
    if (zip.entryCount > 1500)
      throw new DocumentError('Office 压缩包超过 1500 项。');
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      const key = name.normalize().toLowerCase();
      const local = await zip.readLocalFileHeaderPromise(entry);
      if (entry.isEncrypted() || local.generalPurposeBitFlag & 1)
        throw new DocumentError('不支持加密 Office 文件。');
      if (
        names.has(key) ||
        /(^|\/)\.{1,2}(\/|$)|[\\:\0]|\/\//.test(name) ||
        !local.fileName.equals(entry.fileNameRaw) ||
        local.compressionMethod !== entry.compressionMethod
      )
        throw new DocumentError('Office 压缩包包含重复或不安全的条目。');
      names.add(key);
      if (/(^|\/)vbaproject\.bin$/i.test(name))
        throw new DocumentError('不支持含宏的 Office 文件。');
      const stream = await zip.openReadStreamPromise(entry);
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const piece of stream) {
        const chunk = piece as Buffer;
        size += chunk.length;
        total += chunk.length;
        if (size > 12 * MiB || total > 32 * MiB)
          throw new DocumentError('Office 解压超过单项 12 MiB 或总计 32 MiB。');
        if (size > Math.max(1024, entry.compressedSize * 200))
          throw new DocumentError('Office 压缩比超过安全限制。');
        chunks.push(chunk);
      }
      const data = Buffer.concat(chunks);
      if (size !== entry.uncompressedSize || crc32(data) !== entry.crc32)
        throw new DocumentError('Office 压缩包校验失败。');
      if (/\.(xml|rels)$/i.test(name)) {
        if (/<!DOCTYPE|<!ENTITY/i.test(data.toString('utf8')))
          throw new DocumentError('不支持带实体声明的 Office 文件。');
        if (
          key === '[content_types].xml' &&
          /<Override\b[^>]*macroEnabled|vbaProject/i.test(data.toString())
        )
          throw new DocumentError('不支持含宏的 Office 文件。');
      }
      if (!name.endsWith('/')) parts.set(name, data);
    }
  } finally {
    zip.close();
  }
  if (!parts.has('[Content_Types].xml') || !parts.has(main))
    throw new DocumentError('Office 文档结构与扩展名不符。');
  return parts;
}

// Only pass verified bytes to downstream ZIP readers, never a second
// interpretation of the untrusted central directory or local headers.
export async function repack(parts: Parts) {
  const zip = new JSZip();
  for (const [name, data] of parts)
    zip.file(name, data, { createFolders: false });
  return zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
}
