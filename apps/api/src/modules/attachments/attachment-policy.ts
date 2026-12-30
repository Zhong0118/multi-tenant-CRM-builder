import { ApiException } from '../../common/errors/api.exception';
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const MAX_WORKSPACE_FILE_BYTES = 20 * 1024 * 1024;
export const PARSEABLE_FILENAME_PATTERN = '[.](txt|md|pdf|docx|xlsx|pptx|csv)$';
const parseableFilename = new RegExp(PARSEABLE_FILENAME_PATTERN, 'i');
export function initialParseStatus(filename: string) {
  return parseableFilename.test(filename) ? 'PENDING' : 'UNSUPPORTED';
}
export function attachmentFilename(value: string): string {
  // Multipart filenames may arrive as Latin-1 decoded UTF-8 bytes.
  if ([...value].every((c) => c.charCodeAt(0) <= 255)) {
    const decoded = Buffer.from(value, 'latin1').toString('utf8');
    if (!decoded.includes('\uFFFD')) value = decoded;
  }
  return (
    value
      .split(/[\\/]/)
      .pop()!
      .split('')
      .map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? '_' : c))
      .join('')
      .trim()
      .slice(0, 180) || 'attachment'
  );
}
export function validateAttachment(
  name: string,
  content: Buffer,
  limit = MAX_ATTACHMENT_BYTES,
) {
  if (
    !content.length ||
    content.length > limit ||
    !/\.(pdf|png|jpe?g|webp|txt|md|csv|docx|xlsx|pptx)$/i.test(name)
  )
    throw new ApiException('VALIDATION_FAILED', 400, {
      message: `支持 PDF、图片、TXT、MD、CSV、DOCX、XLSX、PPTX，单个文件不超过 ${limit / 1024 / 1024} MB，不能上传空文件。`,
    });
}
