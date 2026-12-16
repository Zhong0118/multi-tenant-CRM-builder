import sharp from 'sharp';
import { attachmentThumbnail } from './attachment-thumbnail';

describe('record attachment thumbnails', () => {
  it('keeps the cover aspect ratio, strips metadata and checks the image format', async () => {
    const bytes = await sharp({
      create: { width: 200, height: 400, channels: 3, background: 'white' },
    })
      .withMetadata()
      .png()
      .toBuffer();
    const output = await attachmentThumbnail('封面.PNG', bytes);
    const metadata = await sharp(output!).metadata();
    expect(metadata).toMatchObject({ format: 'webp', width: 80, height: 160 });
    expect(metadata.exif).toBeUndefined();
    await expect(attachmentThumbnail('封面.jpg', bytes)).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      attachmentThumbnail('封面.png', bytes.subarray(0, 64)),
    ).rejects.toMatchObject({ status: 400 });
    await expect(attachmentThumbnail('投稿.pdf', bytes)).resolves.toBeNull();
  });

  it('rejects animated WebP', async () => {
    const bytes = await sharp(Buffer.from([255, 0, 0, 0, 255, 0]), {
      raw: { width: 1, height: 2, channels: 3, pageHeight: 1 },
    })
      .webp({ delay: [100, 100] })
      .toBuffer();
    await expect(attachmentThumbnail('动画.webp', bytes)).rejects.toMatchObject(
      { status: 400 },
    );
  });
});
