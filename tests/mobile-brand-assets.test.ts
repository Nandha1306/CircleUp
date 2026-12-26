import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { expect, it } from 'vitest';

const directory = resolve('apps/mobile');
const config = JSON.parse(await readFile(resolve(directory, 'app.json'), 'utf8')).expo;

it('provides an opaque square launcher icon with the configured brand background', async () => {
  const icon = sharp(resolve(directory, config.icon));
  const metadata = await icon.metadata();
  expect(metadata).toMatchObject({ format: 'png', width: 1024, height: 1024, hasAlpha: false });
  const { data } = await icon.raw().toBuffer({ resolveWithObject: true });
  expect([...data.subarray(0, 3)]).toEqual([245, 239, 229]);
});

it('keeps both adaptive layers inside the central Android safe zone under circular masks', async () => {
  const adaptive = config.android.adaptiveIcon;
  expect(adaptive.backgroundColor).toBe('#f5efe5');
  for (const image of [adaptive.foregroundImage, adaptive.monochromeImage]) {
    const { data, info } = await sharp(resolve(directory, image)).ensureAlpha().raw()
      .toBuffer({ resolveWithObject: true });
    expect(info).toMatchObject({ width: 1024, height: 1024, channels: 4 });
    let visible = 0;
    let maximumRadius = 0;
    for (let y = 0; y < info.height; y++) {
      for (let x = 0; x < info.width; x++) {
        if (data[(y * info.width + x) * 4 + 3] > 0) {
          visible++;
          maximumRadius = Math.max(maximumRadius, Math.hypot(x - 512, y - 512));
        }
      }
    }
    expect(visible).toBeGreaterThan(10000);
    expect(maximumRadius).toBeLessThan(1024 * 33 / 108);
  }
});

it('resolves the splash plugin image and an opaque 16:9 demo title', async () => {
  const plugin = config.plugins.find((value: unknown) => Array.isArray(value) && value[0] === 'expo-splash-screen');
  expect(plugin?.[1]).toMatchObject({ backgroundColor: '#f5efe5', imageWidth: 160 });
  expect(await sharp(resolve(directory, plugin[1].image)).metadata())
    .toMatchObject({ format: 'png', width: 512, height: 512, hasAlpha: true });
  expect(await sharp('assets/demo/circleup-title.png').metadata())
    .toMatchObject({ format: 'png', width: 1920, height: 1080, hasAlpha: false });
});
