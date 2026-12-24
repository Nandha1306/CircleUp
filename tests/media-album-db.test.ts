import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMediaPool } from '../services/media/src/database.js';
import { FilePrivateObjects } from '../services/media/src/objects.js';
import { PolicyStore } from '../services/media/src/policies.js';
import { ReservationStore } from '../services/media/src/reservations.js';
import { UploadStore } from '../services/media/src/uploads.js';
import { AlbumStore } from '../services/media/src/albums.js';
import { ImageWorker } from '../services/media/src/image-worker.js';
import { createService } from '../packages/server/index.js';
import { register } from '../services/media/src/routes.js';
import { MediaError } from '../services/media/src/errors.js';

describe.skipIf(process.env.MEDIA_DB_TEST !== '1')(
  'Authorized album/content PostgreSQL acceptance',
  () => {
    const pool = createMediaPool(),
      user = randomUUID(),
      organizationId = randomUUID(),
      groups: string[] = [];

    const context = { region: 'IN', organizationId },
      policies = new PolicyStore(pool),
      store = new ReservationStore(pool);

    let objects: FilePrivateObjects,
      uploads: UploadStore,
      albums: AlbumStore,
      worker: ImageWorker,
      root: string;

    let active = true,
      features = true;

    const access = {
      authenticate: async (header?: string) => {
        if (header !== 'Bearer test-album')
          throw new MediaError(401, 'UNAUTHENTICATED', 'Sign in required');
        return user;
      },
      membership: async () => ({
        active,
        groupFeaturesAvailable: features,
        role: 'member' as const,
        ...context,
      }),
      authorizeAdmin: async () => {},
    };

    let app: FastifyInstance;
    const headers = { authorization: 'Bearer test-album' };

    const group = () => {
      const id = randomUUID();
      groups.push(id);
      return id;
    };

    beforeAll(async () => {
      vi.stubEnv('CIRCLEUP_LOCAL', '1');

      app = createService('media', app =>
        register(app, {
          store,
          policies,
          access,
          get uploads() {
            return uploads;
          },
          get albums() {
            return albums;
          },
        }),
      );

      expect((await pool.query('SELECT current_database() name')).rows[0].name).toBe(
        'circleup_media',
      );

      root = await mkdtemp(join(tmpdir(), 'circleup-album-'));
      objects = new FilePrivateObjects(root);
      uploads = new UploadStore(pool, objects);
      albums = new AlbumStore(pool, objects);
      worker = new ImageWorker(pool, objects);
      await worker.ready();
      const scope = { type: 'organization' as const, id: organizationId };
      const current = await policies.read(scope);

      await policies.update(
        user,
        randomUUID(),
        {
          scope,
          expectedVersion: current.version,
          values: { enabled: true, imageMaxBytes: 1_000_000, groupStorageMaxBytes: 10_000_000 },
          reason: 'Isolated album test',
        },
        'album-test',
      );
    });

    afterAll(async () => {
      try {
        await app.close();

        await pool.query(
          'DELETE FROM media.worker_receipts WHERE photo_id IN (SELECT id FROM media.photo_reservations WHERE group_id=ANY($1::uuid[]))',
          [groups],
        );

        await pool.query('DELETE FROM media.completion_receipts WHERE actor_id=$1', [user]);

        await pool.query(
          "DELETE FROM media.outbox WHERE event->'data'->>'groupId'=ANY($1::text[]) OR event->'data'->>'policyId' IN (SELECT id::text FROM media.policies WHERE scope_id=$2)",
          [groups, organizationId],
        );

        await pool.query('DELETE FROM media.photo_reservations WHERE group_id=ANY($1::uuid[])', [
          groups,
        ]);

        await pool.query('DELETE FROM media.albums WHERE group_id=ANY($1::uuid[])', [groups]);
        await pool.query('DELETE FROM media.policy_receipts WHERE actor_id=$1', [user]);

        await pool.query(
          'DELETE FROM media.policy_audit WHERE policy_id IN (SELECT id FROM media.policies WHERE scope_id=$1)',
          [organizationId],
        );

        await pool.query('DELETE FROM media.policies WHERE scope_id=$1', [organizationId]);
      } finally {
        vi.unstubAllEnvs();
        await pool.end();
        if (root) await rm(root, { recursive: true, force: true });
      }
    });

    async function submit(id: string, ready = true, unsafe = false) {
      const bytes = unsafe
        ? Buffer.from('ffd8ff010203', 'hex')
        : await sharp({ create: { width: 80, height: 50, channels: 3, background: 'red' } })
            .jpeg()
            .withMetadata()
            .toBuffer();

      const grant = await store.reserve(
        user,
        id,
        randomUUID(),
        { bytes: bytes.length, contentType: 'image/jpeg', caption: 'Shared test photo' },
        context,
      );

      await uploads.upload(
        user,
        id,
        grant.photoId,
        grant.uploadToken,
        'image/jpeg',
        bytes,
        context,
      );

      await uploads.complete(user, id, grant.photoId, randomUUID(), context, 'album-test');
      if (ready)
        await worker.process({
          id: randomUUID(),
          requestId: 'album-test',
          data: { groupId: id, photoId: grant.photoId },
        });
      return grant;
    }

    it('paginates stable album entries without exposing storage keys or pending original URLs', async () => {
      const id = group();
      await submit(id);
      await submit(id, false);
      await submit(id, true, true);

      await pool.query(
        "UPDATE media.photo_reservations SET created_at='2026-12-21T00:00:00.123456Z' WHERE group_id=$1",
        [id],
      );

      const first = await app.inject({ url: `/v1/groups/${id}/photos?limit=2`, headers });
      expect(first.statusCode).toBe(200);
      const page = first.json();
      expect(page.items).toHaveLength(2);
      expect(page.nextCursor).toBeTruthy();

      const second = await app.inject({
        url: `/v1/groups/${id}/photos?limit=2&cursor=${page.nextCursor}`,
        headers,
      });

      expect(second.json().items).toHaveLength(1);
      const all = [...page.items, ...second.json().items];
      expect(new Set(all.map(p => p.id)).size).toBe(3);

      for (const photo of all) {
        expect(photo.object_key).toBeUndefined();
        if (photo.status !== 'ready') expect(photo.downloadUrl).toBeUndefined();
      }

      expect(
        (await app.inject({ url: `/v1/groups/${id}/photos?cursor=garbage`, headers })).statusCode,
      ).toBe(400);

      expect(
        (await app.inject({ url: `/v1/groups/${id}/photos?limit=101`, headers })).statusCode,
      ).toBe(400);
    });

    it('serves only stripped approved variants with no-store and denies removed users on every read', async () => {
      const id = group(),
        grant = await submit(id),
        path = `/v1/groups/${id}/photos/${grant.photoId}`;

      expect((await app.inject({ url: path, headers })).json().status).toBe('ready');

      for (const variant of ['thumbnail', 'download']) {
        const response = await app.inject({ url: path + '/content?variant=' + variant, headers });
        expect(response.statusCode).toBe(200);
        expect(response.headers['cache-control']).toContain('no-store');
        expect(response.headers['content-type']).toContain('image/webp');
        expect((await sharp(response.rawPayload).metadata()).exif).toBeUndefined();
      }

      expect(
        (await app.inject({ url: path + '/content?variant=original', headers })).statusCode,
      ).toBe(400);

      active = false;
      for (const url of [`/v1/groups/${id}/photos`, path, path + '/content?variant=download'])
        expect((await app.inject({ url, headers })).statusCode).toBe(404);
      active = true;
      expect((await app.inject({ url: path + '/content?variant=download' })).statusCode).toBe(401);
    });

    it('denies submitted/rejected photos, cross-group IDs and unavailable group features', async () => {
      const id = group(),
        pending = await submit(id, false),
        rejected = await submit(id, true, true);

      for (const photo of [pending, rejected])
        expect(
          (
            await app.inject({
              url: `/v1/groups/${id}/photos/${photo.photoId}/content?variant=download`,
              headers,
            })
          ).statusCode,
        ).toBe(404);

      expect(
        (await app.inject({ url: `/v1/groups/${randomUUID()}/photos/${pending.photoId}`, headers }))
          .statusCode,
      ).toBe(404);

      features = false;
      expect((await app.inject({ url: `/v1/groups/${id}/photos`, headers })).statusCode).toBe(403);
      features = true;
    });

    it('rechecks removal after object I/O and never substitutes an original for a missing derivative', async () => {
      const id = group(),
        photo = await submit(id),
        url = `/v1/groups/${id}/photos/${photo.photoId}/content?variant=download`;

      const real = objects.read.bind(objects);

      const read = vi.spyOn(objects, 'read').mockImplementation(async key => {
        const bytes = await real(key);
        active = false;
        return bytes;
      });

      expect((await app.inject({ url, headers })).statusCode).toBe(404);
      read.mockRestore();
      active = true;
      await objects.remove(`private/groups/${id}/photos/${photo.photoId}/approved`);
      expect((await app.inject({ url, headers })).statusCode).toBe(503);

      await pool.query('UPDATE media.photo_reservations SET approved_key=object_key WHERE id=$1', [
        photo.photoId,
      ]);

      expect((await app.inject({ url, headers })).statusCode).toBe(503);
    });
  },
);
