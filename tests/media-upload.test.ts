import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FilePrivateObjects, uploadBodyLimit } from '../services/media/src/objects.js';
import { createService } from '../packages/server/index.js';
import { register } from '../services/media/src/routes.js';
import { demoAccess, demoGroup, demoToken } from '../services/media/src/demo.js';
import type { ReservationStore } from '../services/media/src/reservations.js';
import type { PolicyStore } from '../services/media/src/policies.js';
import type { UploadStore } from '../services/media/src/uploads.js';

afterEach(() => vi.unstubAllEnvs());
const jpeg = Buffer.from('ffd8ff010203', 'hex');

describe('Private upload boundary', () => {
  it('removes each processed variant without deleting its siblings and tolerates repeated cleanup', async () => {
    const root = await mkdtemp(join(tmpdir(), 'circleup-variants-'));
    const objects = new FilePrivateObjects(root);
    const base = `private/groups/${randomUUID()}/photos/${randomUUID()}/`;

    try {
      for (const variant of ['original', 'approved', 'thumbnail']) {
        await objects.put(base + variant, jpeg);
      }

      await objects.remove(base + 'approved');
      expect(await objects.read(base + 'approved')).toBeUndefined();
      expect(await objects.read(base + 'original')).toEqual(jpeg);
      expect(await objects.read(base + 'thumbnail')).toEqual(jpeg);
      await objects.remove(base + 'thumbnail');
      await objects.remove(base + 'thumbnail');
      await objects.remove(base + 'original');

      for (const variant of ['original', 'approved', 'thumbnail']) {
        expect(await objects.read(base + variant)).toBeUndefined();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('publishes whole immutable originals, rejects traversal, and removes expired staging files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'circleup-objects-'));
    const objects = new FilePrivateObjects(root);
    const key = `private/groups/${randomUUID()}/photos/${randomUUID()}/original`;

    try {
      await objects.ready();
      await Promise.all(Array.from({ length: 5 }, () => objects.put(key, jpeg)));
      expect(await objects.read(key)).toEqual(jpeg);

      await expect(objects.put(key, Buffer.from('ffd8ff999999', 'hex'))).rejects.toMatchObject({
        code: 'UPLOAD_MISMATCH',
      });

      await expect(objects.put('../outside', jpeg)).rejects.toThrow('Invalid private object key');

      await expect(objects.put(key, Buffer.alloc(uploadBodyLimit + 1))).rejects.toMatchObject({
        status: 413,
      });

      const staging = join(root, key, '..', `.pending-${randomUUID()}`);
      await writeFile(staging, 'interrupted');
      await objects.remove(key);
      await objects.remove(key);
      expect(await objects.read(key)).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('authenticates before buffering; enforces the body limit, token, image media types and completion key', async () => {
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('NODE_ENV', 'test');
    const photo = randomUUID();
    const upload = vi.fn().mockResolvedValue(undefined);
    const complete = vi.fn().mockResolvedValue({ id: photo, status: 'submitted' });
    const access = { ...demoAccess };

    const app = createService('media', app =>
      register(app, {
        store: { ready: async () => {} } as unknown as ReservationStore,
        policies: {} as PolicyStore,
        access,
        uploads: { upload, complete, ready: async () => {} } as unknown as UploadStore,
      }),
    );

    const url = `/v1/groups/${demoGroup}/photos/${photo}`;

    const headers = {
      authorization: `Bearer ${demoToken}`,
      'upload-token': 'test-upload-token-0001',
      'content-type': 'image/jpeg',
    };

    try {
      expect(
        (
          await app.inject({
            method: 'PUT',
            url: `${url}/upload`,
            headers: { 'content-type': 'image/jpeg' },
            payload: jpeg,
          })
        ).statusCode,
      ).toBe(401);

      expect(upload).not.toHaveBeenCalled();

      expect(
        (await app.inject({ method: 'PUT', url: `${url}/upload`, headers, payload: jpeg }))
          .statusCode,
      ).toBe(204);

      expect(upload).toHaveBeenCalledWith(
        expect.any(String),
        demoGroup,
        photo,
        headers['upload-token'],
        'image/jpeg',
        jpeg,
        { region: 'IN' },
      );

      expect(
        (
          await app.inject({
            method: 'PUT',
            url: `${url}/upload`,
            headers,
            payload: Buffer.alloc(uploadBodyLimit + 1),
          })
        ).json().status,
      ).toBe(413);

      expect(
        (
          await app.inject({
            method: 'PUT',
            url: `${url}/upload`,
            headers: { ...headers, 'content-type': 'application/octet-stream' },
            payload: jpeg,
          })
        ).statusCode,
      ).toBe(415);

      expect(
        (
          await app.inject({
            method: 'PUT',
            url: `${url}/upload`,
            headers: { ...headers, 'upload-token': '' },
            payload: jpeg,
          })
        ).statusCode,
      ).toBe(400);

      expect(
        (
          await app.inject({
            method: 'PUT',
            url: `${url}/upload`,
            headers,
            payload: Buffer.alloc(0),
          })
        ).statusCode,
      ).toBe(400);

      const completionHeaders = {
        authorization: headers.authorization,
        'idempotency-key': randomUUID(),
      };

      expect(
        (
          await app.inject({
            method: 'POST',
            url: `${url}/complete`,
            headers: { authorization: headers.authorization },
          })
        ).statusCode,
      ).toBe(400);

      expect(
        (
          await app.inject({
            method: 'POST',
            url: `${url}/complete`,
            headers: completionHeaders,
            payload: { extra: true },
          })
        ).statusCode,
      ).toBe(400);

      expect(
        (
          await app.inject({ method: 'POST', url: `${url}/complete`, headers: completionHeaders })
        ).json(),
      ).toEqual({ id: photo, status: 'submitted' });

      access.membership = vi.fn().mockResolvedValue({
        active: false,
        role: 'member',
        region: 'IN',
        groupFeaturesAvailable: true,
      });

      expect(
        (await app.inject({ method: 'POST', url: `${url}/complete`, headers: completionHeaders }))
          .statusCode,
      ).toBe(404);

      expect(complete).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });
});
