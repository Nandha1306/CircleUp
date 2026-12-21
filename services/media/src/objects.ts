import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, open, readdir, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { MediaError } from './errors.js';

// Match the gateway's 12 MiB ceiling. Policy may impose a smaller per-image cap.
export const uploadBodyLimit = 12 * 1024 * 1024;
export const contentHash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export function assertPrivateKey(key: string) {
  if (!/^private\/groups\/[0-9a-f-]{36}\/photos\/[0-9a-f-]{36}\/(original|approved|thumbnail)$/.test(key)) throw new Error('Invalid private object key');
}

export interface PrivateObjects {
  ready(): Promise<void>;
  put(key: string, bytes: Buffer): Promise<void>;
  read(key: string): Promise<Buffer | undefined>;
  remove(key: string): Promise<void>;
}

function hasCode(error: unknown, code: string) {
  return !!error && typeof error === 'object' && 'code' in error && error.code === code;
}

// This development adapter has no public URL or HTTP file-serving handler.
// Deployments must inject private durable storage; only Media may write its root.
export class FilePrivateObjects implements PrivateObjects {
  private root: string;
  constructor(root: string) { this.root = resolve(root); }

  private path(key: string) {
    assertPrivateKey(key);
    return resolve(this.root, key);
  }

  async ready() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const probe = resolve(this.root, `.probe-${randomUUID()}`);
    await writeFile(probe, '', { flag: 'wx', mode: 0o600 });
    await unlink(probe);
  }

  async read(key: string) {
    let file;
    try { file = await open(this.path(key), 'r'); }
    catch (error) { if (hasCode(error, 'ENOENT')) return undefined; throw error; }
    try {
      // Bound reads too: a damaged or misconfigured storage provider must not
      // bypass the HTTP limit during completion or identical-upload retries.
      const size = (await file.stat()).size;
      if (size <= 0 || size > uploadBodyLimit) throw new Error('Invalid stored object size');
      const bytes = Buffer.alloc(size);
      let offset = 0;
      while (offset < size) {
        const result = await file.read(bytes, offset, size - offset, offset);
        if (!result.bytesRead) throw new Error('Incomplete private object');
        offset += result.bytesRead;
      }
      return bytes;
    } finally { await file.close(); }
  }

  async put(key: string, bytes: Buffer) {
    if (!bytes.length || bytes.length > uploadBodyLimit) throw new MediaError(413, 'IMAGE_TOO_LARGE', 'Upload exceeds the transport limit');
    const destination = this.path(key);
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    const pending = resolve(dirname(destination), `.pending-${randomUUID()}`);
    try {
      await writeFile(pending, bytes, { flag: 'wx', mode: 0o600 });
      try {
        // A hard link publishes a whole file without overwriting an existing
        // original. A retry after a lost DB response may find that original.
        await link(pending, destination);
      } catch (error) {
        if (!hasCode(error, 'EEXIST')) throw error;
        const previous = await this.read(key);
        if (!previous || contentHash(previous) !== contentHash(bytes)) {
          throw new MediaError(409, 'UPLOAD_MISMATCH', 'A different original already exists');
        }
      }
    } finally { await unlink(pending).catch(error => { if (!hasCode(error, 'ENOENT')) throw error; }); }
  }

  async remove(key: string) {
    const path = this.path(key);
    const target = basename(path);
    // Expired reservations never revive. Remove their original and any staging
    // files left by a crashed upload, without touching another photo directory.
    let files: string[];
    try { files = await readdir(dirname(path)); }
    catch (error) { if (hasCode(error, 'ENOENT')) return; throw error; }
    for (const name of files) {
      if (name !== target && !/^\.pending-[0-9a-f-]{36}$/.test(name)) continue;
      await unlink(resolve(dirname(path), name)).catch(error => { if (!hasCode(error, 'ENOENT')) throw error; });
    }
  }
}

// Only identify the container here. Decode/pixel limits, EXIF removal and safe
// thumbnails belong to MO-A04; signature checks never mark an image approved.
export function imageType(bytes: Buffer) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return undefined;
}
