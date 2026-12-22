import {randomFillSync} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import sharp from 'sharp';

// A decodable synthetic transport fixture, not a representative camera photo.
// High-entropy pixels keep most bytes in image data; JPEG comment segments
// supply the small remainder so the input is exactly 10 decimal MB.
async function main() {
  const target = 10_000_000;
  const pixels = randomFillSync(Buffer.alloc(4000 * 3000 * 3));
  let image: Buffer | undefined;
  for (let quality = 100; quality >= 1; quality--) {
    const candidate = await sharp(pixels, {raw: {width: 4000, height: 3000, channels: 3}})
      .jpeg({quality}).toBuffer();
    if (candidate.length <= target - 4) { image = candidate; break; }
  }
  if (!image) throw new Error('Cannot generate a fixture within the target size');
  let remaining = target - image.length;
  const comments: Buffer[] = [];
  while (remaining > 0) {
    let size = Math.min(remaining, 65_537);
    // Every comment needs a marker and a two-byte length. Avoid a short tail.
    if (remaining - size > 0 && remaining - size < 4) size -= 4;
    const comment = Buffer.alloc(size);
    comment[0] = 0xff;
    comment[1] = 0xfe;
    comment.writeUInt16BE(size - 2, 2);
    comments.push(comment);
    remaining -= size;
  }
  const output = process.argv[2];
  if (!output) throw new Error('Usage: node --import tsx scripts/media-performance-fixture.ts <output.jpg>');
  const bytes = Buffer.concat([image.subarray(0, -2), ...comments, image.subarray(-2)]);
  await sharp(bytes).raw().toBuffer(); // Verify actual decoding, not just the file header.
  await writeFile(output, bytes, {flag: 'wx'});
  console.log(JSON.stringify({sourceKind: 'synthetic', bytes: bytes.length, jpegCommentBytes: target - image.length,
    width: 4000, height: 3000, acceptance: 'Pending'}));
}
void main().catch(error => { console.error(error.message); process.exitCode = 1; });
