import sharp from 'sharp';
import { ApiException } from '../../common/errors/api.exception';

function pngIsAnimated(bytes: Buffer): boolean {
  // libvips may report a single page for APNG.
  for (
    let offset = 8;
    offset + 12 <= bytes.length;
    offset += bytes.readUInt32BE(offset) + 12
  ) {
    if (bytes.toString('ascii', offset + 4, offset + 8) === 'acTL') return true;
  }
  return false;
}

export async function staticImage(
  filename: string,
  bytes: Buffer,
  ocr = false,
) {
  const extension = /\.(png|jpe?g|webp)$/i.exec(filename)?.[1].toLowerCase();
  if (!extension) return null;
  const format = extension === 'jpg' ? 'jpeg' : extension;
  try {
    const validHeader =
      format === 'png'
        ? bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
          !pngIsAnimated(bytes)
        : format === 'jpeg'
          ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
          : bytes.toString('ascii', 0, 4) === 'RIFF' &&
            bytes.toString('ascii', 8, 12) === 'WEBP';
    if (!validHeader) throw new Error();
    const image = sharp(bytes, {
      limitInputPixels: 32_000_000,
      failOn: 'warning',
    });
    const metadata = await image.metadata();
    if (metadata.format !== format || (metadata.pages ?? 1) !== 1)
      throw new Error();
    if (ocr)
      return await image
        .rotate()
        .resize(1800, 1800, { fit: 'inside', withoutEnlargement: true })
        .flatten({ background: 'white' })
        .jpeg({ quality: 85 })
        .toBuffer();
    return await image
      .rotate()
      .resize(160, 160, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
  } catch {
    throw new ApiException('VALIDATION_FAILED', 400, {
      message:
        '请上传格式与扩展名一致的静态 JPEG、PNG 或 WebP 图片，像素总数不超过 3200 万。',
    });
  }
}

export function attachmentThumbnail(filename: string, bytes: Buffer) {
  return staticImage(filename, bytes);
}
