import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';
import { ValkeyEvents } from '../services/media/src/outbox.js';
import { ImageConsumer } from '../services/media/src/image-consumer.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMediaPool } from '../services/media/src/database.js';
import { FilePrivateObjects, contentHash } from '../services/media/src/objects.js';
import { UploadStore } from '../services/media/src/uploads.js';
import { ImageWorker } from '../services/media/src/image-worker.js';

describe.skipIf(process.env.MEDIA_DB_TEST !== '1')('Image worker PostgreSQL acceptance', () => {
  const messages: string[] = [];
  const pool = createMediaPool();
  const group = randomUUID();
  let root: string;
  let objects: FilePrivateObjects;
  let worker: ImageWorker;

  const key = (id: string, variant = 'original') =>
    `private/groups/${group}/photos/${id}/${variant}`;

  beforeAll(async () => {
    expect((await pool.query('SELECT current_database() name')).rows[0].name).toBe(
      'circleup_media',
    );

    root = await mkdtemp(join(tmpdir(), 'circleup-worker-'));
    objects = new FilePrivateObjects(root);
    worker = new ImageWorker(pool, objects);
    await worker.ready();
    await pool.query('INSERT INTO media.albums(group_id) VALUES($1)', [group]);
  });

  afterAll(async () => {
    try {
      await pool.query('DELETE FROM media.worker_failures WHERE message_id=ANY($1::text[])', [
        messages,
      ]);

      await pool.query(
        'DELETE FROM media.worker_receipts WHERE photo_id IN (SELECT id FROM media.photo_reservations WHERE group_id=$1)',
        [group],
      );

      await pool.query("DELETE FROM media.outbox WHERE event->'data'->>'groupId'=$1", [group]);
      await pool.query('DELETE FROM media.photo_reservations WHERE group_id=$1', [group]);
      await pool.query('DELETE FROM media.albums WHERE group_id=$1', [group]);
    } finally {
      await pool.end();
      if (root) await rm(root, { recursive: true, force: true });
    }
  });

  async function submit(bytes: Buffer) {
    const id = randomUUID();
    await objects.put(key(id), bytes);

    await pool.query(
      `INSERT INTO media.photo_reservations(id,group_id,uploader_id,bytes,content_type,object_key,upload_token,status,expires_at,idempotency_key,request_hash,uploaded_bytes,content_hash)
      VALUES($1,$2,$3,$4,'image/jpeg',$5,'private-test-token','submitted',now()+interval '1 day',$6,'test',$4,$7)`,
      [id, group, randomUUID(), bytes.length, key(id), randomUUID(), contentHash(bytes)],
    );

    await pool.query('UPDATE media.albums SET used_bytes=used_bytes+$2 WHERE group_id=$1', [
      group,
      bytes.length,
    ]);

    return { id: randomUUID(), requestId: 'worker-test', data: { groupId: group, photoId: id } };
  }

  const image = () =>
    sharp({ create: { width: 640, height: 400, channels: 3, background: 'blue' } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();

  const row = async (id: string) =>
    (await pool.query('SELECT * FROM media.photo_reservations WHERE id=$1', [id])).rows[0];

  const count = async (id: string) =>
    (await pool.query("SELECT * FROM media.outbox WHERE event->'data'->>'photoId'=$1", [id]))
      .rowCount;

  it('concurrent same/different event retries publish one ready outcome after safe derivatives exist', async () => {
    const job = await submit(await image());
    const id = job.data.photoId;

    await Promise.all([
      worker.process(job),
      worker.process(job),
      worker.process({ ...job, id: randomUUID() }),
    ]);

    expect((await row(id)).status).toBe('ready');
    expect(await count(id)).toBe(1);
    const { rows: [ready] } = await pool.query("SELECT event FROM media.outbox WHERE event->'data'->>'photoId'=$1", [id]);
    expect(ready.event.data).toEqual({ groupId: group, photoId: id, actorId: (await row(id)).uploader_id });
    const approved = await objects.read(key(id, 'approved'));
    expect(approved).toBeDefined();
    const meta = await sharp(approved!).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.width).toBe(400);
    expect((await sharp((await objects.read(key(id, 'thumbnail')))!).metadata()).height).toBe(320);
  });

  it('rejects unsafe originals privately and releases used quota exactly once', async () => {
    const before = (
      await pool.query('SELECT used_bytes FROM media.albums WHERE group_id=$1', [group])
    ).rows[0].used_bytes;

    const job = await submit(Buffer.from('ffd8ff010203', 'hex'));
    await worker.process(job);
    await worker.process({ ...job, id: randomUUID() });
    const photo = await row(job.data.photoId);
    expect(photo.status).toBe('rejected');
    expect(photo.approved_key).toBeNull();
    expect(await objects.read(key(job.data.photoId, 'approved'))).toBeUndefined();
    expect(await count(job.data.photoId)).toBe(1);
    const { rows: [refused] } = await pool.query("SELECT event FROM media.outbox WHERE event->'data'->>'photoId'=$1", [job.data.photoId]);
    expect(refused.event.data).toEqual({ groupId: group, photoId: job.data.photoId });
    await new UploadStore(pool, objects).cleanupExpired(group);
    expect(await objects.read(key(job.data.photoId))).toBeUndefined();
    expect((await row(job.data.photoId)).storage_cleanup_pending).toBe(false);

    expect(
      (await pool.query('SELECT used_bytes FROM media.albums WHERE group_id=$1', [group])).rows[0]
        .used_bytes,
    ).toBe(before);
  });

  it('storage failure rolls back outcome and dedup, then restart safely reuses immutable derivatives', async () => {
    const job = await submit(await image());
    const real = objects.put.bind(objects);

    const put = vi.spyOn(objects, 'put').mockImplementation(async (key, bytes) => {
      if (key.endsWith('thumbnail')) throw new Error('Storage outage');
      await real(key, bytes);
    });

    await expect(worker.process(job)).rejects.toThrow();
    put.mockRestore();
    expect((await row(job.data.photoId)).status).toBe('submitted');
    expect(await count(job.data.photoId)).toBe(0);
    await new ImageWorker(pool, new FilePrivateObjects(root)).process(job);
    expect((await row(job.data.photoId)).status).toBe('ready');
  });

  it('missing original remains retryable without marking approved or committing a receipt', async () => {
    const job = await submit(await image());
    await objects.remove(key(job.data.photoId));
    await expect(worker.process(job)).rejects.toThrow('Original unavailable');
    expect((await row(job.data.photoId)).status).toBe('submitted');

    expect(
      (await pool.query('SELECT 1 FROM media.worker_receipts WHERE event_id=$1', [job.id]))
        .rowCount,
    ).toBe(0);
  });

  const used = async () =>
    Number(
      (await pool.query('SELECT used_bytes FROM media.albums WHERE group_id=$1', [group])).rows[0]
        .used_bytes,
    );

  const envelope = (job: Awaited<ReturnType<typeof submit>>) =>
    JSON.stringify({
      ...job,
      type: 'photo.submitted',
      version: 1,
      source: 'media',
      subject: group,
      occurredAt: new Date().toISOString(),
    });

  // One queue message delivered again on every tick, so these run without Valkey.
  function redelivering(worker: ImageWorker, raw: string) {
    const id = randomUUID();
    messages.push(id);
    const sent: string[] = [];
    const consumer = new ImageConsumer(pool, {} as ValkeyEvents, worker, 'retries');

    vi.spyOn(
      consumer as unknown as { command: (args: string[]) => Promise<unknown> },
      'command',
    ).mockImplementation(async args => {
      sent.push(args[0]!);
      return args[0] === 'XAUTOCLAIM' ? ['0-0', [[id, ['event', raw]]]] : 'OK';
    });

    const failures = async () =>
      (
        await pool.query(
          'SELECT attempts,dead_lettered FROM media.worker_failures WHERE message_id=$1',
          [id],
        )
      ).rows[0];

    return {
      tick: () => consumer.tick(),
      count: (name: string) => sent.filter(command => command === name).length,
      failures,
    };
  }

  const broken = () => {
    const storage = new FilePrivateObjects(root);
    vi.spyOn(storage, 'read').mockRejectedValue(new Error('Storage outage'));
    return new ImageWorker(pool, storage);
  };

  it('rejects the photo after the fifth failed attempt and gives its space back', async () => {
    const before = await used();
    const job = await submit(await image());
    const queue = redelivering(broken(), envelope(job));

    for (let i = 0; i < 4; i++) await queue.tick();
    expect((await row(job.data.photoId)).status).toBe('submitted');
    expect(queue.count('XACK')).toBe(0);

    await queue.tick();
    const photo = await row(job.data.photoId);
    expect(photo.status).toBe('rejected');
    expect(photo.rejection_code).toBe('IMAGE_PROCESSING_FAILED');
    expect(photo.processed_at).not.toBeNull();
    expect(photo.storage_cleanup_pending).toBe(true);
    expect(await used()).toBe(before);
    expect(queue.count('XADD')).toBe(1);
    expect(queue.count('XACK')).toBe(1);
    expect(await queue.failures()).toMatchObject({ attempts: 5, dead_lettered: true });

    const { rows } = await pool.query(
      "SELECT event FROM media.outbox WHERE event->'data'->>'photoId'=$1",
      [job.data.photoId],
    );

    expect(rows.map(found => found.event.type)).toEqual(['photo.rejected']);

    // The same event again, and another event for the same photo.
    await worker.fail(job);
    await worker.fail({ ...job, id: randomUUID() });
    expect(await used()).toBe(before);
    expect(await count(job.data.photoId)).toBe(1);
  });

  it('giving up leaves a ready photo unchanged', async () => {
    const job = await submit(await image());
    await worker.process(job);
    const before = await used();

    await worker.fail({ ...job, id: randomUUID() });

    expect((await row(job.data.photoId)).status).toBe('ready');
    expect(await used()).toBe(before);
    expect(await count(job.data.photoId)).toBe(1);
  });

  it('keeps the message pending when the rejection fails, and finishes it on the next try', async () => {
    const job = await submit(await image());
    const failing = broken();
    const fail = vi.spyOn(failing, 'fail').mockRejectedValueOnce(new Error('Database down'));
    const queue = redelivering(failing, envelope(job));

    for (let i = 0; i < 4; i++) await queue.tick();
    await expect(queue.tick()).rejects.toThrow('Database down');
    expect(queue.count('XACK')).toBe(0);
    expect((await row(job.data.photoId)).status).toBe('submitted');
    expect((await queue.failures()).dead_lettered).toBe(false);

    await queue.tick();
    expect(fail).toHaveBeenCalledTimes(2);
    expect(queue.count('XACK')).toBe(1);
    expect((await row(job.data.photoId)).status).toBe('rejected');
    expect((await queue.failures()).dead_lettered).toBe(true);
  });

  it('dead-letters and acknowledges a message that cannot be read', async () => {
    const queue = redelivering(worker, 'invalid-json');

    for (let i = 0; i < 5; i++) await queue.tick();

    expect(queue.count('XADD')).toBe(1);
    expect(queue.count('XACK')).toBe(1);
    expect(await queue.failures()).toMatchObject({ attempts: 5, dead_lettered: true });
  });

  it.skipIf(!process.env.MEDIA_WORKER_TEST_VALKEY)(
    'TLS stream delivery, lost ACK replay, reclaim and durable poison-message dead lettering',
    async () => {
      const tlsRoot = process.env.MEDIA_WORKER_TEST_TLS!;

      const events = new ValkeyEvents(process.env.MEDIA_WORKER_TEST_VALKEY!, {
        ca: readFileSync(join(tlsRoot, 'media/ca.pem')),
        cert: readFileSync(join(tlsRoot, 'media/cert.pem')),
        key: readFileSync(join(tlsRoot, 'media/key.pem')),
      });

      const consumer = new ImageConsumer(pool, events, worker, 'acceptance');
      const command = (...args: string[]) => events.client.sendCommand(args);

      try {
        await consumer.ready();
        const job = await submit(await image());

        const envelope = {
          ...job,
          type: 'photo.submitted',
          version: 1,
          source: 'media',
          subject: group,
          occurredAt: new Date().toISOString(),
        };

        const send = async (raw: string) => {
          const id = String(await command('XADD', 'media.events', '*', 'event', raw));
          messages.push(id);
          return id;
        };

        const delivery = await send(JSON.stringify(envelope));
        const originalCommand = events.client.sendCommand.bind(events.client);

        const ack = vi
          .spyOn(
            consumer as unknown as { command: (args: string[]) => Promise<unknown> },
            'command',
          )
          .mockImplementation(async (args, ...options) => {
            if (args[0] === 'XACK') throw new Error('ACK lost');
            return originalCommand(args, ...options);
          });

        await expect(consumer.tick()).rejects.toThrow('ACK lost');
        ack.mockRestore();
        expect((await row(job.data.photoId)).status).toBe('ready');

        await command(
          'XCLAIM',
          'media.events',
          'media-image-worker-v1',
          'stopped-worker',
          '0',
          delivery,
          'IDLE',
          '61000',
        );

        await consumer.tick();
        await send(JSON.stringify(envelope));
        await consumer.tick();
        expect(await count(job.data.photoId)).toBe(1);
        const poison = await send('invalid-json');
        await consumer.tick();

        for (let i = 0; i < 4; i++) {
          await command(
            'XCLAIM',
            'media.events',
            'media-image-worker-v1',
            'stopped-worker',
            '0',
            poison,
            'IDLE',
            '61000',
          );

          await new ImageConsumer(pool, events, new ImageWorker(pool, objects), 'restarted').tick();
        }

        expect(
          (
            await pool.query(
              'SELECT attempts,dead_lettered FROM media.worker_failures WHERE message_id=$1',
              [poison],
            )
          ).rows[0],
        ).toMatchObject({ attempts: 5, dead_lettered: true });

        expect(Number(await command('XLEN', 'media.events.dead'))).toBe(1);

        if (process.env.MEDIA_WORKER_TEST_IMAGE) {
          const config = {
            PGHOST: 'host.docker.internal',
            PGPORT: process.env.PGPORT ?? '5432',
            PGDATABASE: 'circleup_media',
            PGUSER: process.env.PGUSER ?? '',
            PGPASSWORD: process.env.PGPASSWORD ?? '',
            NODE_ENV: 'test',
            CIRCLEUP_LOCAL: '1',
            MEDIA_OBJECT_ROOT: '/objects',
            MEDIA_VALKEY_URL: 'rediss://host.docker.internal:16479',
            MEDIA_VALKEY_CA_FILE: '/run/tls/ca.pem',
            MEDIA_VALKEY_CERT_FILE: '/run/tls/cert.pem',
            MEDIA_VALKEY_KEY_FILE: '/run/tls/key.pem',
          };

          const envFile = join(tlsRoot, 'worker.env');

          writeFileSync(
            envFile,
            Object.entries(config)
              .map(([key, value]) => `${key}=${value}`)
              .join('\n'),
            { mode: 0o600 },
          );

          const output = execFileSync(
            'docker',
            [
              'run',
              '--rm',
              '--read-only',
              '--memory',
              '512m',
              '--cpus',
              '1',
              '--env-file',
              envFile,
              '--mount',
              `type=bind,source=${root},target=/objects`,
              '--mount',
              `type=bind,source=${join(tlsRoot, 'media')},target=/run/tls,readonly`,
              '--entrypoint',
              'node',
              process.env.MEDIA_WORKER_TEST_IMAGE,
              'worker.mjs',
              '--check',
            ],
            { encoding: 'utf8', timeout: 30000 },
          );

          expect(output).toContain('Image worker ready');
        }

        const pending = (await command(
          'XPENDING',
          'media.events',
          'media-image-worker-v1',
        )) as unknown as [number];

        expect(pending[0]).toBe(0);
      } finally {
        await events.close();
      }
    },
  );
});
