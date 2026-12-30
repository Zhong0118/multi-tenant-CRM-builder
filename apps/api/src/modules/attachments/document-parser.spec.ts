import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { offlineParser, type DocumentParserAdapter } from './document-parser';
import { VisionParser } from './vision-parser';

const signal = new AbortController().signal;
afterEach(() => jest.restoreAllMocks());

it('keeps the offline adapter local and returns the common document shape', async () => {
  jest.replaceProperty(process, 'env', {
    ...process.env,
    FILE_TEXT_ENABLED: 'true',
    FILE_OCR_ENABLED: 'true',
  });
  const data = Buffer.from('合成正文');
  expect(await offlineParser.parse('sample.md', data, signal)).toEqual({
    status: 'READY',
    text: '合成正文',
    metadata: null,
    parserRevision: 'office-1',
    error: null,
  });
  expect(await offlineParser.parse('scan.png', data, signal)).toMatchObject({
    status: 'UNSUPPORTED',
    text: null,
  });
});

it('bounds a static page, strips EXIF and rejects animation or excessive pixels before transcription', async () => {
  const send = jest.fn(async (image: Buffer) => {
    const info = await sharp(image).metadata();
    expect(info).toMatchObject({ format: 'jpeg', width: 1800, height: 900 });
    expect(info.exif).toBeUndefined();
    return '转写\f无伪造页码';
  });
  const parser: DocumentParserAdapter = new VisionParser(1, send);
  const png = (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: 'white' } })
      .withMetadata()
      .png()
      .toBuffer();
  expect(await parser.parse('scan.png', await png(2400, 1200), signal)).toEqual(
    {
      status: 'READY',
      parserRevision: 'vision-1',
      metadata: [],
      text: '转写\n无伪造页码',
      error: null,
    },
  );
  const animated = await sharp(Buffer.from([255, 0, 0, 0, 255, 0]), {
    raw: { width: 1, height: 2, channels: 3, pageHeight: 1 },
  })
    .webp({ delay: [100, 100] })
    .toBuffer();
  expect(await parser.parse('scan.webp', animated, signal)).toMatchObject({
    error: 'OCR_INVALID_IMAGE',
  });
  expect(
    await parser.parse('scan.png', await png(8001, 4000), signal),
  ).toMatchObject({ error: 'OCR_INVALID_IMAGE' });
  expect(send).toHaveBeenCalledTimes(1);
});

it('runs Poppler with no credentials, rejects excess pages and kills a stuck reader', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'crm-ocr-'));
  jest.replaceProperty(process, 'env', {
    ...process.env,
    PATH: dir,
    AI_MODEL_KEYRING: 'secret',
    DATABASE_URL: 'private',
  });
  const send = jest.fn();
  const parse = () =>
    new VisionParser(1, send).parse(
      'scan.pdf',
      Buffer.from('synthetic'),
      signal,
    );
  const stub = (body: string) =>
    writeFile(
      join(dir, 'pdfinfo'),
      '#!/bin/sh\n[ -z "$AI_MODEL_KEYRING$DATABASE_URL" ] || exit 1\n' + body,
      { mode: 0o700 },
    );
  try {
    await stub('echo "Pages: 11"');
    expect(await parse()).toMatchObject({ error: 'OCR_PAGE_LIMIT' });
    await stub('trap "" TERM; exec /bin/sleep 20');
    expect(await parse()).toMatchObject({ error: 'OCR_TIMEOUT' });
    expect(send).not.toHaveBeenCalled();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 10000);
