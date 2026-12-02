import type { Response } from 'express';

export function sendAttachment(
  res: Response,
  filename: string,
  content: Buffer,
) {
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="attachment"; filename*=UTF-8''${encodeURIComponent(filename)}`,
  );
  res.send(content);
}
