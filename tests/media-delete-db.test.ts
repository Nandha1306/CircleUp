import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { createMediaPool } from '../services/media/src/database.js';
import { FilePrivateObjects, contentHash } from '../services/media/src/objects.js';
import { DeletionStore } from '../services/media/src/deletions.js';
import { UploadStore } from '../services/media/src/uploads.js';
import { AlbumStore } from '../services/media/src/albums.js';
import sharp from 'sharp';
import { PolicyStore } from '../services/media/src/policies.js';
import { ReservationStore } from '../services/media/src/reservations.js';
import { ImageWorker } from '../services/media/src/image-worker.js';

describe.skipIf(process.env.MEDIA_DB_TEST !== '1')('Photo deletion PostgreSQL invariants', () => {
  const pool = createMediaPool();

  const group = randomUUID(),
    uploader = randomUUID(),
    owner = randomUUID(),
    other = randomUUID();

  const organizationId = randomUUID();
  const context = { region: 'IN', organizationId };
  const bytes = Buffer.from('ffd8ff010203', 'hex');

  let root: string,
    objects: FilePrivateObjects,
    deletes: DeletionStore,
    uploads: UploadStore,
    albums: AlbumStore;

  const key = (id: string, variant: string) => `private/groups/${group}/photos/${id}/${variant}`;

  const totals = async () =>
    (
      await pool.query('SELECT used_bytes,reserved_bytes FROM media.albums WHERE group_id=$1', [
        group,
      ])
    ).rows[0];

  const row = async (id: string) =>
    (await pool.query('SELECT * FROM media.photo_reservations WHERE id=$1', [id])).rows[0];

  async function seed(status: 'reserved' | 'submitted' | 'ready' | 'rejected' | 'expired') {
    const id = randomUUID();

    await pool.query(
      `INSERT INTO media.photo_reservations
      (id,group_id,uploader_id,bytes,content_type,object_key,upload_token,status,expires_at,idempotency_key,request_hash,
       uploaded_bytes,content_hash,uploaded_at,approved_key,thumbnail_key)
      VALUES($1,$2,$3,$4,'image/jpeg',$5,'test-upload-token',$6,now()+interval '1 day',$7,'test',$4,$8,now(),$9,$10)`,
      [
        id,
        group,
        uploader,
        bytes.length,
        key(id, 'original'),
        status,
        randomUUID(),
        contentHash(bytes),
        key(id, 'approved'),
        key(id, 'thumbnail'),
      ],
    );

    if (status === 'reserved')
      await pool.query(
        'UPDATE media.albums SET reserved_bytes=reserved_bytes+$2 WHERE group_id=$1',
        [group, bytes.length],
      );
    if (status === 'submitted' || status === 'ready')
      await pool.query('UPDATE media.albums SET used_bytes=used_bytes+$2 WHERE group_id=$1', [
        group,
        bytes.length,
      ]);
    await objects.put(key(id, 'original'), bytes);
    return id;
  }

  beforeAll(async () => {
    expect((await pool.query('SELECT current_database() name')).rows[0].name).toBe(
      'circleup_media',
    );

    root = await mkdtemp(join(tmpdir(), 'circleup-delete-'));
    objects = new FilePrivateObjects(root);
    deletes = new DeletionStore(pool);
    uploads = new UploadStore(pool, objects);
    albums = new AlbumStore(pool, objects);
    await deletes.ready();
    const policies = new PolicyStore(pool);
    const scope = { type: 'organization' as const, id: organizationId };
    const current = await policies.read(scope);

    await policies.update(
      owner,
      randomUUID(),
      {
        scope,
        expectedVersion: current.version,
        values: {
          enabled: true,
          imageMaxBytes: 1024 * 1024,
          groupStorageMaxBytes: 10 * 1024 * 1024,
        },
        reason: 'Isolated deletion test',
      },
      'delete-test',
    );

    await pool.query('INSERT INTO media.albums(group_id) VALUES($1)', [group]);
  });

  afterAll(async () => {
    try {
      await pool.query('DELETE FROM media.deletion_receipts WHERE group_id=$1', [group]);
      await pool.query('DELETE FROM media.completion_receipts WHERE group_id=$1', [group]);

      await pool.query(
        'DELETE FROM media.worker_receipts WHERE photo_id IN (SELECT id FROM media.photo_reservations WHERE group_id=$1)',
        [group],
      );

      await pool.query("DELETE FROM media.outbox WHERE event->'data'->>'groupId'=$1", [group]);
      await pool.query('DELETE FROM media.photo_reservations WHERE group_id=$1', [group]);
      await pool.query('DELETE FROM media.albums WHERE group_id=$1', [group]);
      await pool.query('DELETE FROM media.policy_receipts WHERE actor_id=$1', [owner]);

      await pool.query(
        "DELETE FROM media.outbox WHERE event->'data'->>'scopeId'=$1 OR event->'data'->>'policyId' IN (SELECT id::text FROM media.policies WHERE scope_id=$1)",
        [organizationId],
      );

      await pool.query(
        'DELETE FROM media.policy_audit WHERE policy_id IN (SELECT id FROM media.policies WHERE scope_id=$1)',
        [organizationId],
      );

      await pool.query('DELETE FROM media.policies WHERE scope_id=$1', [organizationId]);
    } finally {
      await pool.end();
      if (root) await rm(root, { recursive: true, force: true });
    }
  });

  it('authorizes uploader or owner, hides cross-group IDs and releases reserved quota once on concurrent retries', async () => {
    const before = await totals();

    const id = await seed('reserved'),
      receipt = randomUUID();

    await expect(
      deletes.delete(other, group, id, randomUUID(), 'member', 'deny'),
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      deletes.delete(owner, randomUUID(), id, randomUUID(), 'owner', 'deny'),
    ).rejects.toMatchObject({ status: 404 });

    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        deletes.delete(uploader, group, id, i < 4 ? receipt : randomUUID(), 'member', 'delete'),
      ),
    );

    expect(await totals()).toEqual(before);
    expect((await row(id)).status).toBe('deleted');

    await expect(
      uploads.upload(uploader, group, id, 'test-upload-token', 'image/jpeg', bytes, context),
    ).rejects.toMatchObject({ status: 409 });

    await expect(albums.metadata(uploader, group, id, context)).rejects.toMatchObject({
      status: 404,
    });

    const another = await seed('reserved');

    await expect(
      deletes.delete(uploader, group, another, receipt, 'member', 'mismatch'),
    ).rejects.toMatchObject({ status: 409 });

    await deletes.delete(owner, group, another, randomUUID(), 'owner', 'owner');
    expect(await totals()).toEqual(before);

    const events = (
      await pool.query(
        "SELECT event FROM media.outbox WHERE event->>'type'='photo.deleted' AND event->'data'->>'photoId'=$1",
        [id],
      )
    ).rows;

    expect(events).toHaveLength(1);
    const ajv = new Ajv({ strict: false });
    addFormats(ajv);

    const validate = ajv.compile(
      JSON.parse(readFileSync('docs v2/valkey-events.schema.json', 'utf8')),
    );

    expect(validate(events[0].event), JSON.stringify(validate.errors)).toBe(true);
  });

  it('prevents completion receipt replay and late processing from reviving a deleted photo', async () => {
    const before = await totals();

    const id = await seed('submitted'),
      completeKey = randomUUID();

    await pool.query(
      'INSERT INTO media.completion_receipts(actor_id,idempotency_key,group_id,photo_id,response) VALUES($1,$2,$3,$4,$5)',
      [uploader, completeKey, group, id, { id, status: 'submitted' }],
    );

    await deletes.delete(owner, group, id, randomUUID(), 'owner', 'delete');

    await expect(
      uploads.complete(uploader, group, id, completeKey, context, 'complete'),
    ).rejects.toMatchObject({ status: 404 });

    const job = { id: randomUUID(), requestId: 'late', data: { groupId: group, photoId: id } };
    await new ImageWorker(pool, objects).process(job);
    await new ImageWorker(pool, objects).process(job);
    expect((await row(id)).status).toBe('deleted');

    expect(
      (await pool.query('SELECT 1 FROM media.worker_receipts WHERE event_id=$1', [job.id]))
        .rowCount,
    ).toBe(1);

    expect(await totals()).toEqual(before);
  });

  it('tells each reader whether the photo is theirs, without naming the uploader', async () => {
    const id = await seed('ready');

    for (const [reader, mine] of [[uploader, true], [other, false], [owner, false]] as const) {
      const { items } = await albums.list(group, context, 25, undefined, undefined, reader);

      expect(items.find(item => item.id === id)).toMatchObject({ mine });
      expect(await albums.metadata(reader, group, id, context)).toMatchObject({ mine });
      expect(JSON.stringify(items)).not.toContain(uploader);
    }
  });

  it('denies content immediately and retains cleanup for retry after storage failure', async () => {
    const before = await totals();
    const id = await seed('ready');
    const webp = Buffer.from('524946460000000057454250', 'hex');
    await objects.put(key(id, 'approved'), webp);
    await objects.put(key(id, 'thumbnail'), webp);
    await deletes.delete(uploader, group, id, randomUUID(), 'member', 'delete');

    await expect(albums.content(uploader, group, id, 'download', context)).rejects.toMatchObject({
      status: 404,
    });

    expect((await albums.list(group, context)).items.some(item => item.id === id)).toBe(false);
    const originalRemove = objects.remove.bind(objects);

    const remove = vi.spyOn(objects, 'remove').mockImplementation(async objectKey => {
      if (objectKey === key(id, 'original')) throw new Error('outage');
      await originalRemove(objectKey);
    });

    await expect(uploads.cleanupExpired(group)).rejects.toThrow();
    remove.mockRestore();
    expect((await row(id)).storage_cleanup_pending).toBe(true);
    await new UploadStore(pool, objects).cleanupExpired(group);
    expect((await row(id)).storage_cleanup_pending).toBe(false);
    for (const variant of ['original', 'approved', 'thumbnail'])
      expect(await objects.read(key(id, variant))).toBeUndefined();
    expect(await totals()).toEqual(before);
  });

  it('serializes real completion and worker races against deletion', async () => {
    const before = await totals();

    const image = await sharp({
      create: { width: 32, height: 32, channels: 3, background: 'blue' },
    })
      .jpeg()
      .toBuffer();

    const reservations = new ReservationStore(pool);

    async function uploaded() {
      const grant = await reservations.reserve(
        uploader,
        group,
        randomUUID(),
        { contentType: 'image/jpeg', bytes: image.length },
        context,
      );

      await uploads.upload(
        uploader,
        group,
        grant.photoId,
        grant.uploadToken,
        'image/jpeg',
        image,
        context,
      );

      return grant.photoId;
    }

    const completing = await uploaded();

    const results = await Promise.allSettled([
      uploads.complete(uploader, group, completing, randomUUID(), context, 'race-complete'),
      deletes.delete(uploader, group, completing, randomUUID(), 'member', 'race-delete'),
    ]);

    expect(results[1].status).toBe('fulfilled');
    if (results[0].status === 'rejected') expect(results[0].reason.status).toBe(404);
    expect((await row(completing)).status).toBe('deleted');
    const processing = await uploaded();
    await uploads.complete(uploader, group, processing, randomUUID(), context, 'submit');

    await Promise.all([
      new ImageWorker(pool, objects).process({
        id: randomUUID(),
        requestId: 'race-worker',
        data: { groupId: group, photoId: processing },
      }),
      deletes.delete(owner, group, processing, randomUUID(), 'owner', 'race-delete'),
    ]);

    expect((await row(processing)).status).toBe('deleted');
    expect(await totals()).toEqual(before);
    await uploads.cleanupExpired(group);

    for (const id of [completing, processing]) {
      for (const variant of ['original', 'approved', 'thumbnail'])
        expect(await objects.read(key(id, variant))).toBeUndefined();
    }
  });

  it('lets an admin remove a photo by its ID alone and frees the storage once', async () => {
    const before = await totals();

    const id = await seed('ready'),
      admin = randomUUID(),
      receipt = randomUUID();

    await deletes.removeByAdmin(admin, id, receipt, 'Not allowed', 'admin-remove');
    await deletes.removeByAdmin(admin, id, receipt, 'Not allowed', 'admin-remove');
    await deletes.removeByAdmin(admin, id, randomUUID(), 'Again', 'admin-remove');

    expect((await row(id)).status).toBe('deleted');
    expect(await totals()).toEqual(before);
    expect((await albums.list(group, context)).items.some(item => item.id === id)).toBe(false);

    expect(
      (
        await pool.query(
          "SELECT 1 FROM media.outbox WHERE event->>'type'='photo.deleted' AND event->'data'->>'photoId'=$1",
          [id],
        )
      ).rowCount,
    ).toBe(1);

    await expect(
      deletes.removeByAdmin(admin, randomUUID(), randomUUID(), 'Not allowed', 'unknown'),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('queues one contract-valid record of who removed the photo and why', async () => {
    const ajv = new Ajv({ strict: false });
    addFormats(ajv);
    const valid = ajv.compile(JSON.parse(readFileSync('docs v2/valkey-events.schema.json', 'utf8')));
    const records = async (photo: string) =>
      (
        await pool.query(
          "SELECT id,event FROM media.outbox WHERE event->>'type'='photo.removed_by_admin' AND event->'data'->>'photoId'=$1",
          [photo],
        )
      ).rows;

    const id = await seed('ready'),
      admin = randomUUID(),
      receipt = randomUUID();

    await deletes.removeByAdmin(admin, id, receipt, 'Not allowed', 'admin-record');
    await deletes.removeByAdmin(admin, id, receipt, 'Not allowed', 'admin-record');
    await deletes.removeByAdmin(randomUUID(), id, randomUUID(), 'Too late', 'admin-record');

    const [record, ...others] = await records(id);
    expect(others).toEqual([]);
    expect(valid(record.event)).toBe(true);
    expect(record.event).toMatchObject({
      id: record.id,
      subject: group,
      data: { groupId: group, photoId: id, actorId: admin, reason: 'Not allowed' },
    });

    // The owner's own delete is not an admin removal.
    const own = await seed('ready');
    await deletes.delete(owner, group, own, randomUUID(), 'owner', 'own-delete');
    expect(await records(own)).toEqual([]);
  });

  it('keeps the photo when the removal record cannot be saved', async () => {
    const id = await seed('ready');
    const broken = {
      query: pool.query.bind(pool),
      connect: async () => {
        const client = await pool.connect();

        return {
          release: () => client.release(),
          query: (text: string, values?: unknown[]) => {
            if ((values?.[1] as { type?: string } | undefined)?.type === 'photo.removed_by_admin') {
              throw new Error('Injected outbox failure');
            }

            return client.query(text, values);
          },
        };
      },
    } as unknown as typeof pool;

    await expect(
      new DeletionStore(broken).removeByAdmin(randomUUID(), id, randomUUID(), 'Not allowed', 'broken'),
    ).rejects.toThrow('Injected outbox failure');
    expect((await row(id)).status).toBe('ready');
  });

  it('shows a reported photo only as its processed image', async () => {
    const id = await seed('ready');
    const image = await sharp({
      create: { width: 8, height: 8, channels: 3, background: 'red' },
    })
      .webp()
      .toBuffer();
    await objects.put(key(id, 'approved'), image);
    expect(await albums.reported(id)).toEqual(image);

    // A wrong key in the database must not expose the original upload.
    await pool.query('UPDATE media.photo_reservations SET approved_key=object_key WHERE id=$1', [id]);
    await expect(albums.reported(id)).rejects.toMatchObject({ status: 503 });

    await deletes.delete(owner, group, id, randomUUID(), 'owner', 'delete');
    await expect(albums.reported(id)).rejects.toMatchObject({ status: 404 });
    await expect(albums.reported(await seed('submitted'))).rejects.toMatchObject({ status: 404 });
    await expect(albums.reported(randomUUID())).rejects.toMatchObject({ status: 404 });
  });

  it('does not release already released rejected or expired quota', async () => {
    const before = await totals();

    for (const status of ['rejected', 'expired'] as const) {
      const id = await seed(status);
      await deletes.delete(owner, group, id, randomUUID(), 'owner', 'delete');
      expect(await totals()).toEqual(before);
    }
  });
});
