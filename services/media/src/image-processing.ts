import sharp from 'sharp';
import { imageType, uploadBodyLimit } from './objects.js';

// Fixed Stage A safety limits, independent of mutable upload policy. Limit
// decoder concurrency/cache as well as dimensions to bound native memory use.
export const imagePixelLimit = 40_000_000;
sharp.cache(false);
sharp.concurrency(1);

/** An image that must be rejected, with a stable reason code. */
export class UnsafeImage extends Error {
  /** The code doubles as the error message. */
  constructor(readonly code: string) {
    super(code);
  }
}

/** Decode and re-encode an upload into a clean WebP image and thumbnail. */
export async function processImage(bytes: Buffer, declaredType: string) {
  if (!bytes.length || bytes.length > uploadBodyLimit) {
    throw new UnsafeImage('IMAGE_BYTE_LIMIT');
  }

  if (imageType(bytes) !== declaredType) throw new UnsafeImage('IMAGE_TYPE_MISMATCH');

  const input = () =>
    sharp(bytes, {
      failOn: 'warning',
      limitInputPixels: imagePixelLimit,
      unlimited: false
    });

  try {
    const meta = await input().metadata();

    if (
      !['jpeg', 'png', 'webp'].includes(meta.format ?? '') ||
      !meta.width ||
      !meta.height ||
      meta.width * meta.height > imagePixelLimit ||
      (meta.pages ?? 1) !== 1
    ) {
      throw new UnsafeImage('IMAGE_DIMENSIONS');
    }

    // Full decode/re-encode, auto-orient, and default metadata stripping produce
    // approved bytes. Neither original metadata nor a client filename is copied.
    const approved = await input()
      .rotate()
      .webp({ quality: 85 })
      .timeout({ seconds: 5 })
      .toBuffer({ resolveWithObject: true });

    if (approved.data.length > uploadBodyLimit) {
      throw new UnsafeImage('IMAGE_OUTPUT_LIMIT');
    }

    const thumbnail = await sharp(approved.data, {
      limitInputPixels: imagePixelLimit,
      failOn: 'warning'
    })
      .resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 75 })
      .timeout({ seconds: 5 })
      .toBuffer();

    return {
      approved: approved.data,
      thumbnail,
      width: approved.info.width,
      height: approved.info.height
    };
  } catch (error) {
    if (error instanceof UnsafeImage) throw error;
    // Decoder diagnostics can contain input details. Store a stable code only.
    throw new UnsafeImage('IMAGE_DECODE_FAILED');
  }
}
