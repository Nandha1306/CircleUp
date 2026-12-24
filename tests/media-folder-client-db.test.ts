import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { createService } from '../packages/server/index.js';
import { createMediaClient } from '../packages/media-client/index';
import { createMediaPool } from '../services/media/src/database';
import { FolderStore } from '../services/media/src/folders';
import { PolicyStore } from '../services/media/src/policies';
import { ReservationStore } from '../services/media/src/reservations';
import { AlbumStore } from '../services/media/src/albums';
import type { PrivateObjects } from '../services/media/src/objects';
import { register } from '../services/media/src/routes';

describe.skipIf(process.env.MEDIA_DB_TEST !== '1')(
  'Shared folder client against local Media routes and PostgreSQL',
  () => {
    const pool = createMediaPool();

    const group = randomUUID(),
      owner = randomUUID(),
      member = randomUUID(),
      organizationId = randomUUID();

    const context = { region: 'IN', organizationId };
    const objects = new Map<string, Buffer>();

    const storage: PrivateObjects = {
      ready: async () => {},
      put: async (key, bytes) => {
        objects.set(key, bytes);
      },
      read: async key => objects.get(key),
      remove: async key => {
        objects.delete(key);
      },
    };

    const policies = new PolicyStore(pool),
      store = new ReservationStore(pool);

    const folders = new FolderStore(pool),
      albums = new AlbumStore(pool, storage);

    let active = true;
    let verifiedDatabase = false;

    const access = {
      authenticate: async (authorization?: string) =>
        authorization === 'Bearer owner' ? owner : member,
      membership: async (user: string) => ({
        active,
        role: user === owner ? ('owner' as const) : ('member' as const),
        groupFeaturesAvailable: true,
        ...context,
      }),
      authorizeAdmin: async () => {},
    };

    let app: ReturnType<typeof createService>;
    let transport: typeof fetch;

    beforeAll(async () => {
      expect((await pool.query('SELECT current_database() AS name')).rows[0].name).toBe(
        'circleup_media',
      );

      verifiedDatabase = true;
      vi.stubEnv('CIRCLEUP_LOCAL', '1');
      vi.stubEnv('NODE_ENV', 'test');
      const scope = { type: 'organization' as const, id: organizationId };

      await policies.update(
        owner,
        randomUUID(),
        {
          scope,
          expectedVersion: (await policies.read(scope)).version,
          values: { enabled: true, imageMaxBytes: 100000, groupStorageMaxBytes: 1000000 },
          reason: 'Isolated folder client integration test',
        },
        'folder-client-test',
      );

      app = createService('media', instance =>
        register(instance, { store, policies, folders, albums, access }),
      );

      // Local Fastify injection exercises routing and serialization without a gateway or network listener.
      transport = async (input, init) => {
        const url = new URL(String(input), 'http://local.test');
        const headers = Object.fromEntries(new Headers(init?.headers).entries());

        const response = await app.inject({
          method: (init?.method ?? 'GET') as 'GET',
          url: url.pathname + url.search,
          headers,
          ...(typeof init?.body === 'string' ? { payload: init.body } : {}),
        });

        return new Response(
          response.statusCode === 204 || response.statusCode === 304
            ? null
            : Uint8Array.from(response.rawPayload),
          {
            status: response.statusCode,
            headers: response.headers as Record<string, string>,
          },
        );
      };
    });

    afterAll(async () => {
      try {
        await app?.close();
        if (!verifiedDatabase) return;
        await pool.query('DELETE FROM media.folder_receipts WHERE actor_id=$1', [owner]);
        await pool.query('DELETE FROM media.photo_reservations WHERE group_id=$1', [group]);
        await pool.query('DELETE FROM media.folders WHERE group_id=$1', [group]);
        await pool.query('DELETE FROM media.albums WHERE group_id=$1', [group]);

        await pool.query(
          "DELETE FROM media.outbox WHERE event->'data'->>'groupId'=$1 OR event->'data'->>'scopeId'=$2 OR event->'data'->>'policyId' IN (SELECT id::text FROM media.policies WHERE scope_id=$2)",
          [group, organizationId],
        );

        await pool.query('DELETE FROM media.policy_receipts WHERE actor_id=$1', [owner]);

        await pool.query(
          'DELETE FROM media.policy_audit WHERE policy_id IN (SELECT id FROM media.policies WHERE scope_id=$1)',
          [organizationId],
        );

        await pool.query('DELETE FROM media.policies WHERE scope_id=$1', [organizationId]);
      } finally {
        await pool.end();
        vi.unstubAllEnvs();
      }
    });

    it('organizes a ready photo while preserving bytes and enforcing membership', async () => {
      const ownerClient = createMediaClient('/v1', async () => 'owner', transport);
      const memberClient = createMediaClient('/v1', async () => 'member', transport);

      const image = await sharp({
        create: { width: 8, height: 8, channels: 3, background: 'blue' },
      })
        .webp()
        .toBuffer();

      const grant = await store.reserve(
        owner,
        group,
        randomUUID(),
        { contentType: 'image/webp', bytes: image.length },
        context,
      );

      const prefix = `private/groups/${group}/photos/${grant.photoId}`;
      await storage.put(prefix + '/original', image);
      await storage.put(prefix + '/approved', image);
      await storage.put(prefix + '/thumbnail', image);

      // Seed the processed state directly to isolate folder operations from upload workers.
      await pool.query(
        "UPDATE media.photo_reservations SET status='ready', approved_key=$2, thumbnail_key=$3 WHERE id=$1",
        [grant.photoId, prefix + '/approved', prefix + '/thumbnail'],
      );

      await pool.query(
        'UPDATE media.albums SET reserved_bytes=reserved_bytes-$2, used_bytes=used_bytes+$2 WHERE group_id=$1',
        [group, image.length],
      );

      const totals = async () =>
        (
          await pool.query('SELECT used_bytes,reserved_bytes FROM media.albums WHERE group_id=$1', [
            group,
          ])
        ).rows[0];

      const before = await totals();
      const folder = await ownerClient.createFolder(group, ' Trip ', randomUUID());
      expect(folder.name).toBe('Trip');
      expect((await memberClient.folders(group)).items[0].id).toBe(folder.id);

      await expect(memberClient.createFolder(group, 'Denied', randomUUID())).rejects.toMatchObject({
        status: 403,
      });

      expect((await ownerClient.renameFolder(group, folder.id, 'Holiday', randomUUID())).name).toBe(
        'Holiday',
      );

      await ownerClient.movePhoto(group, grant.photoId, folder.id, randomUUID());

      expect((await memberClient.list(group, undefined, undefined, folder.id)).items[0].id).toBe(
        grant.photoId,
      );

      await expect(
        memberClient.movePhoto(group, grant.photoId, null, randomUUID()),
      ).rejects.toMatchObject({ status: 403 });

      expect(
        (await ownerClient.setCover(group, folder.id, grant.photoId, randomUUID())).coverPhotoId,
      ).toBe(grant.photoId);

      expect(
        Buffer.from(
          await (await memberClient.content(group, grant.photoId, 'thumbnail')).arrayBuffer(),
        ),
      ).toEqual(image);

      expect(
        (await ownerClient.setCover(group, folder.id, null, randomUUID())).coverPhotoId,
      ).toBeNull();

      await ownerClient.setCover(group, folder.id, grant.photoId, randomUUID());
      await ownerClient.deleteFolder(group, folder.id, randomUUID());
      expect((await memberClient.folders(group)).items).toHaveLength(0);

      expect(
        (await memberClient.list(group, undefined, undefined, 'unfiled')).items[0],
      ).toMatchObject({ id: grant.photoId, folderId: null });

      expect(await totals()).toEqual(before);
      for (const variant of ['original', 'approved', 'thumbnail'])
        expect(await storage.read(prefix + '/' + variant)).toEqual(image);
      active = false;

      try {
        await expect(memberClient.folders(group)).rejects.toMatchObject({ status: 404 });
      } finally {
        active = true;
      }
    });
  },
);
