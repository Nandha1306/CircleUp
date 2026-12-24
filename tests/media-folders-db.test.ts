import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMediaPool } from '../services/media/src/database.js';
import { PolicyStore } from '../services/media/src/policies.js';
import { FolderStore } from '../services/media/src/folders.js';
import { DeletionStore } from '../services/media/src/deletions.js';
import { MediaError } from '../services/media/src/errors.js';

describe.skipIf(process.env.MEDIA_DB_TEST !== '1')('Media folders PostgreSQL', () => {
  const pool = createMediaPool();
  const user = randomUUID();
  const org = randomUUID();
  const group = randomUUID();
  const context = { region: 'IN', organizationId: org };
  const policies = new PolicyStore(pool);
  const folders = new FolderStore(pool);
  let policyId: string;

  beforeAll(async () => {
    const current = await policies.read({ type: 'organization', id: org });

    await policies.update(
      user,
      randomUUID(),
      {
        scope: { type: 'organization', id: org },
        expectedVersion: current.version,
        values: { enabled: true, imageMaxBytes: 1_000_000, groupStorageMaxBytes: 10_000_000 },
        reason: 'Folder DB test',
      },
      'media-folders-db',
    );

    policyId = (
      await pool.query(
        "SELECT id FROM media.policies WHERE scope_type='organization' AND scope_id=$1",
        [org],
      )
    ).rows[0].id;
  });

  afterAll(async () => {
    try {
      await pool.query('DELETE FROM media.folder_receipts WHERE actor_id=$1', [user]);
      await pool.query('DELETE FROM media.deletion_receipts WHERE actor_id=$1', [user]);
      await pool.query("DELETE FROM media.outbox WHERE event->'data'->>'groupId'=$1", [group]);
      await pool.query('DELETE FROM media.photo_reservations WHERE group_id=$1', [group]);
      await pool.query('DELETE FROM media.folders WHERE group_id=$1', [group]);
      await pool.query('DELETE FROM media.albums WHERE group_id=$1', [group]);

      if (policyId) {
        await pool.query('DELETE FROM media.policy_receipts WHERE actor_id=$1', [user]);
        await pool.query('DELETE FROM media.policy_audit WHERE policy_id=$1', [policyId]);
        await pool.query('DELETE FROM media.policies WHERE id=$1', [policyId]);
      }
    } finally {
      await pool.end();
    }
  });

  it('creates and renames folders with scoped receipts, rejects mismatches, and tombstones deletes', async () => {
    await folders.ready();

    const created = await folders.mutate(
      user,
      group,
      null,
      'create',
      { name: 'Trips' },
      'media-folder-db-key-01',
      'owner',
      context,
      'test',
    );

    expect(created).toMatchObject({ groupId: group, name: 'Trips' });
    const folderId = (created as { id: string }).id;

    await expect(
      folders.mutate(
        user,
        group,
        folderId,
        'rename',
        { name: 'Other' },
        'media-folder-db-key-01',
        'owner',
        context,
        'test',
      ),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_MISMATCH' });

    await folders.mutate(
      user,
      group,
      folderId,
      'rename',
      { name: '  Holiday  ' },
      'media-folder-db-key-02',
      'owner',
      context,
      'test',
    );

    expect((await folders.list(group, context, 25)).items[0].name).toBe('Holiday');

    const second = await folders.mutate(
      user,
      group,
      null,
      'create',
      { name: 'Other' },
      'media-folder-db-key-05',
      'owner',
      context,
      'test',
    );

    const secondId = (second as { id: string }).id;
    const photoId = randomUUID();
    await pool.query('UPDATE media.albums SET used_bytes=321 WHERE group_id=$1', [group]);

    await pool.query(
      `INSERT INTO media.photo_reservations(id,group_id,uploader_id,bytes,content_type,object_key,upload_token,status,
      expires_at,idempotency_key,request_hash,folder_id) VALUES($1,$2,$3,321,'image/jpeg',$4,$5,'ready',now(),$6,'test',$7)`,
      [
        photoId,
        group,
        user,
        `private/groups/${group}/photos/${photoId}/original`,
        randomUUID(),
        'media-photo-folder-key-001',
        folderId,
      ],
    );

    await expect(
      folders.mutate(
        user,
        randomUUID(),
        folderId,
        'move',
        { photoId, folderId },
        randomUUID(),
        'owner',
        context,
        'cross-group',
      ),
    ).rejects.toMatchObject({ status: 404 });

    await pool.query("UPDATE media.photo_reservations SET status='submitted' WHERE id=$1", [
      photoId,
    ]);

    await expect(
      folders.mutate(
        user,
        group,
        folderId,
        'cover',
        { photoId },
        randomUUID(),
        'owner',
        context,
        'processing-cover',
      ),
    ).rejects.toMatchObject({ code: 'INVALID_FOLDER_COVER' });

    await pool.query("UPDATE media.photo_reservations SET status='ready' WHERE id=$1", [photoId]);

    await folders.mutate(
      user,
      group,
      folderId,
      'cover',
      { photoId },
      'media-folder-db-key-06',
      'owner',
      context,
      'test',
    );

    await expect(
      folders.mutate(
        user,
        group,
        secondId,
        'cover',
        { photoId },
        'media-folder-db-key-09',
        'owner',
        context,
        'test',
      ),
    ).rejects.toMatchObject({ code: 'INVALID_FOLDER_COVER' });

    await folders.mutate(
      user,
      group,
      secondId,
      'move',
      { photoId, folderId: secondId },
      'media-folder-db-key-07',
      'owner',
      context,
      'test',
    );

    expect(
      (await pool.query('SELECT cover_photo_id FROM media.folders WHERE id=$1', [folderId])).rows[0]
        .cover_photo_id,
    ).toBeNull();

    await folders.mutate(
      user,
      group,
      null,
      'move',
      { photoId, folderId: null },
      randomUUID(),
      'owner',
      context,
      'unfile',
    );

    expect(
      (await pool.query('SELECT folder_id FROM media.photo_reservations WHERE id=$1', [photoId]))
        .rows[0].folder_id,
    ).toBeNull();

    await folders.mutate(
      user,
      group,
      secondId,
      'move',
      { photoId, folderId: secondId },
      randomUUID(),
      'owner',
      context,
      'refile',
    );

    await folders.mutate(
      user,
      group,
      secondId,
      'cover',
      { photoId },
      'media-folder-db-key-08',
      'owner',
      context,
      'test',
    );

    await new DeletionStore(pool).delete(
      user,
      group,
      photoId,
      'media-photo-delete-key-001',
      'owner',
      'test',
    );

    expect(
      (await pool.query('SELECT cover_photo_id FROM media.folders WHERE id=$1', [secondId])).rows[0]
        .cover_photo_id,
    ).toBeNull();

    const preserved = randomUUID();
    await pool.query('UPDATE media.albums SET used_bytes=321 WHERE group_id=$1', [group]);

    await pool.query(
      `INSERT INTO media.photo_reservations(id,group_id,uploader_id,bytes,content_type,object_key,upload_token,status,
      expires_at,idempotency_key,request_hash,folder_id) VALUES($1,$2,$3,321,'image/jpeg',$4,$5,'ready',now(),$6,'test',$7)`,
      [
        preserved,
        group,
        user,
        `private/groups/${group}/photos/${preserved}/original`,
        randomUUID(),
        'media-photo-folder-key-002',
        folderId,
      ],
    );

    await folders.mutate(
      user,
      group,
      folderId,
      'delete',
      {},
      'media-folder-db-key-03',
      'owner',
      context,
      'test',
    );

    await expect(
      folders.mutate(
        user,
        group,
        folderId,
        'rename',
        { name: 'Again' },
        'media-folder-db-key-04',
        'owner',
        context,
        'test',
      ),
    ).rejects.toBeInstanceOf(MediaError);

    expect((await folders.list(group, context, 25)).items.map(item => item.id)).toEqual([secondId]);

    expect(
      (
        await pool.query('SELECT status,folder_id FROM media.photo_reservations WHERE id=$1', [
          preserved,
        ])
      ).rows[0],
    ).toMatchObject({ status: 'ready', folder_id: null });

    expect(
      Number(
        (await pool.query('SELECT used_bytes FROM media.albums WHERE group_id=$1', [group])).rows[0]
          .used_bytes,
      ),
    ).toBe(321);
  });
});
