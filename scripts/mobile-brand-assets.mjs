import { readFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const assets = new URL('../apps/mobile/assets/', import.meta.url);
const demo = new URL('../assets/demo/', import.meta.url);
const mark = await readFile(new URL('brand/mark.svg', assets));
const background = '#f5efe5';

await mkdir(assets, { recursive: true });
await mkdir(demo, { recursive: true });

// Keep adaptive layers transparent: Android supplies its own background and mask.
for (const name of ['adaptive-icon.png', 'monochrome-icon.png']) {
  await sharp(mark).png().toFile(fileURLToPath(new URL(name, assets)));
}

// Store/iOS icons need an opaque square; the OS applies rounded corners itself.
await sharp(mark).flatten({ background }).png()
  .toFile(fileURLToPath(new URL('icon.png', assets)));

// Trim internal launcher padding so imageWidth controls the visible splash mark.
await sharp(mark).trim().resize(512, 512, { fit: 'contain', background: '#00000000' })
  .png().toFile(fileURLToPath(new URL('splash-icon.png', assets)));

const demoSvg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
  <rect width="1920" height="1080" fill="${background}"/>
  <path d="M530 416 A176 176 0 1 0 530 664" fill="none" stroke="#181818" stroke-width="72" stroke-linecap="round"/>
  <circle cx="582" cy="364" r="36" fill="#181818"/>
  <text x="760" y="590" font-family="Arial, Helvetica, sans-serif" font-size="160" font-weight="700" letter-spacing="-7" fill="#181818">circleup.</text>
</svg>`);
await sharp(demoSvg).flatten({ background }).png()
  .toFile(fileURLToPath(new URL('circleup-title.png', demo)));

console.log('Generated CircleUp icon, adaptive layers, splash mark and 1920×1080 demo title.');
