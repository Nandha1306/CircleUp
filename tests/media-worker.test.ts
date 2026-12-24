import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FilePrivateObjects } from '../services/media/src/objects.js';
import { describe, it, expect } from 'vitest';
import { processImage } from '../services/media/src/image-processing.js';
import { parsePhotoJob } from '../services/media/src/image-consumer.js';
import { uploadBodyLimit } from '../services/media/src/objects.js';

describe('Image safety processing', () => {
  it('auto-orients and strips EXIF from approved images and bounded thumbnails', async () => {
    const bytes = await sharp({
      create: { width: 640, height: 400, channels: 3, background: 'red' },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .withExif({ IFD0: { Artist: 'Private test owner' } })
      .toBuffer();

    const result = await processImage(bytes, 'image/jpeg');
    expect([result.width, result.height]).toEqual([400, 640]);

    for (const output of [result.approved, result.thumbnail]) {
      const meta = await sharp(output).metadata();
      expect(meta.exif).toBeUndefined();
      expect(meta.xmp).toBeUndefined();
      expect(meta.icc).toBeUndefined();
      expect(meta.format).toBe('webp');
    }

    const thumb = await sharp(result.thumbnail).metadata();
    expect(thumb.height).toBe(320);
    expect(thumb.width).toBe(200);
  });

  it('fully decodes PNG and WebP without enlarging small thumbnails', async () => {
    for (const format of ['png', 'webp'] as const) {
      const bytes = await sharp({
        create: { width: 20, height: 10, channels: 4, background: '#0000' },
      })
        [format]()
        .toBuffer();

      const image = await processImage(bytes, `image/${format}`);
      expect((await sharp(image.thumbnail).metadata()).width).toBe(20);
    }
  });

  it('rejects signature-only, truncated and mismatched input', async () => {
    const frames = await Promise.all(
      ['red', 'blue'].map(background =>
        sharp({ create: { width: 20, height: 10, channels: 3, background } })
          .png()
          .toBuffer(),
      ),
    );

    const animated = await sharp(frames, { join: { animated: true } })
      .webp()
      .toBuffer();

    await expect(processImage(animated, 'image/webp')).rejects.toMatchObject({
      code: 'IMAGE_DIMENSIONS',
    });

    await expect(
      processImage(Buffer.from('ffd8ff010203', 'hex'), 'image/jpeg'),
    ).rejects.toMatchObject({ code: 'IMAGE_DECODE_FAILED' });

    const png = await sharp({ create: { width: 20, height: 10, channels: 3, background: 'blue' } })
      .png()
      .toBuffer();

    await expect(processImage(png, 'image/jpeg')).rejects.toMatchObject({
      code: 'IMAGE_TYPE_MISMATCH',
    });

    await expect(processImage(png.subarray(0, 40), 'image/png')).rejects.toThrow();
  });

  it('rejects compressed images exceeding pixel limits and excessive bytes', async () => {
    const bytes = await sharp({
      create: { width: 6500, height: 6500, channels: 3, background: 'white' },
    })
      .png()
      .toBuffer();

    await expect(processImage(bytes, 'image/png')).rejects.toThrow();

    await expect(
      processImage(Buffer.alloc(uploadBodyLimit + 1), 'image/png'),
    ).rejects.toMatchObject({ code: 'IMAGE_BYTE_LIMIT' });
  });

  it('deletes only the requested private variant and preserves its siblings', async () => {
    const root = await mkdtemp(join(tmpdir(), 'circleup-variants-'));
    const objects = new FilePrivateObjects(root);
    const base = `private/groups/${randomUUID()}/photos/${randomUUID()}/`;

    try {
      for (const variant of ['original', 'approved', 'thumbnail'])
        await objects.put(base + variant, Buffer.from('ffd8ff010203', 'hex'));
      await objects.remove(base + 'approved');
      expect(await objects.read(base + 'approved')).toBeUndefined();
      expect(await objects.read(base + 'original')).toBeDefined();
      expect(await objects.read(base + 'thumbnail')).toBeDefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('rejects malformed jobs and ignores unrelated Media events', () => {
    expect(parsePhotoJob('{"type":"photo.ready"}')).toBeUndefined();
    expect(() => parsePhotoJob('{"type":"photo.submitted"}')).toThrow();
    expect(() => parsePhotoJob('x'.repeat(17000))).toThrow();
  });
});
