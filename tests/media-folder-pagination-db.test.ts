import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMediaPool } from '../services/media/src/database';
import { FolderStore } from '../services/media/src/folders';
import { PolicyStore } from '../services/media/src/policies';
import { AlbumStore } from '../services/media/src/albums';
import type { PrivateObjects } from '../services/media/src/objects';

describe.skipIf(process.env.MEDIA_DB_TEST !== '1')(
  'Folder pagination and concurrent receipts',
  () => {
    const pool = createMediaPool();

    const actor = randomUUID(),
      organization = randomUUID();

    const context = { region: 'IN', organizationId: organization };

    const folders = new FolderStore(pool),
      policies = new PolicyStore(pool);

    const albums = new AlbumStore(pool, {} as PrivateObjects);
    const groups: string[] = [];

    const create = async (group: string, name: string, key = randomUUID()) => {
      const result = await folders.mutate(
        actor,
        group,
        null,
        'create',
        { name },
        key,
        'owner',
        context,
        'pagination-test',
      );

      return result!;
    };

    beforeAll(async () => {
      expect((await pool.query('SELECT current_database() AS name')).rows[0].name).toBe(
        'circleup_media',
      );

      const scope = { type: 'organization' as const, id: organization };

      await policies.update(
        actor,
        randomUUID(),
        {
          scope,
          expectedVersion: (await policies.read(scope)).version,
          values: { enabled: true, imageMaxBytes: 1000, groupStorageMaxBytes: 10000 },
          reason: 'Isolated folder pagination test',
        },
        'folder-test',
      );
    });

    afterAll(async () => {
      try {
        await pool.query('DELETE FROM media.folder_receipts WHERE actor_id=$1', [actor]);

        await pool.query('DELETE FROM media.photo_reservations WHERE group_id=ANY($1::uuid[])', [
          groups,
        ]);

        await pool.query('DELETE FROM media.folders WHERE group_id=ANY($1::uuid[])', [groups]);
        await pool.query('DELETE FROM media.albums WHERE group_id=ANY($1::uuid[])', [groups]);

        await pool.query(
          "DELETE FROM media.outbox WHERE event->'data'->>'groupId'=ANY($1::text[]) OR event->'data'->>'scopeId'=$2 OR event->'data'->>'policyId' IN (SELECT id::text FROM media.policies WHERE scope_id=$2)",
          [groups, organization],
        );

        await pool.query('DELETE FROM media.policy_receipts WHERE actor_id=$1', [actor]);

        await pool.query(
          'DELETE FROM media.policy_audit WHERE policy_id IN (SELECT id FROM media.policies WHERE scope_id=$1)',
          [organization],
        );

        await pool.query('DELETE FROM media.policies WHERE scope_id=$1', [organization]);
      } finally {
        await pool.end();
      }
    });

    it('keeps microsecond folder pages complete and rejects another group cursor', async () => {
      const group = randomUUID();
      groups.push(group);
      const created = await Promise.all(['One', 'Two', 'Three'].map(name => create(group, name)));

      for (let i = 0; i < created.length; i++) {
        await pool.query(
          "UPDATE media.folders SET created_at='2026-12-24T00:00:00Z'::timestamptz + $2 * interval '1 microsecond' WHERE id=$1",
          [created[i].id, i + 1],
        );
      }

      const seen: string[] = [];
      let cursor: string | undefined;

      do {
        const page = await folders.list(group, context, 1, cursor);
        seen.push(...page.items.map(item => item.id));
        cursor = page.nextCursor;
        if (cursor)
          await expect(folders.list(randomUUID(), context, 1, cursor)).rejects.toMatchObject({
            status: 400,
          });
      } while (cursor && seen.length < 5);

      expect(seen).toEqual(created.map(item => item.id));
    });

    it('accepts generated folder-filtered photo cursors and rejects cross-filter reuse', async () => {
      const group = randomUUID();
      groups.push(group);
      const folder = await create(group, 'Filtered');

      for (let i = 0; i < 3; i++) {
        const id = randomUUID();

        await pool.query(
          `INSERT INTO media.photo_reservations
        (id,group_id,uploader_id,bytes,content_type,object_key,upload_token,status,expires_at,idempotency_key,request_hash,folder_id)
        VALUES($1,$2,$3,10,'image/jpeg',$4,'fixture-upload-token','ready',now()+interval '1 hour',$5,'fixture',$6)`,
          [
            id,
            group,
            actor,
            `private/groups/${group}/photos/${id}/original`,
            randomUUID(),
            folder.id,
          ],
        );
      }

      const first = await albums.list(group, context, 1, undefined, folder.id);
      expect(first.nextCursor).toBeDefined();
      const next = await albums.list(group, context, 1, first.nextCursor, folder.id);
      expect(next.items).toHaveLength(1);
      expect(next.items[0].id).not.toBe(first.items[0].id);

      await expect(
        albums.list(group, context, 1, first.nextCursor, 'unfiled'),
      ).rejects.toMatchObject({ status: 400 });
    });

    it('concurrent create retries commit one folder and one event', async () => {
      const group = randomUUID();
      groups.push(group);
      const key = randomUUID();

      const results = await Promise.all(
        Array.from({ length: 8 }, () => create(group, 'Once', key)),
      );

      expect(new Set(results.map(item => item.id)).size).toBe(1);
      expect((await folders.list(group, context, 25)).items).toHaveLength(1);

      expect(
        (
          await pool.query(
            "SELECT id FROM media.outbox WHERE event->>'type'='media.folder.changed' AND event->'data'->>'groupId'=$1",
            [group],
          )
        ).rowCount,
      ).toBe(1);

      await expect(
        folders.mutate(
          actor,
          group,
          results[0].id,
          'rename',
          { name: 'Denied' },
          randomUUID(),
          'member',
          context,
          'deny',
        ),
      ).rejects.toMatchObject({ status: 403 });
    });
  },
);
