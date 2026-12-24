import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { readFileSync } from 'node:fs';
import { createMediaPool } from '../services/media/src/database.js';
import { ReservationStore } from '../services/media/src/reservations.js';
import { PolicyStore } from '../services/media/src/policies.js';
import { UploadStore } from '../services/media/src/uploads.js';
import { FilePrivateObjects } from '../services/media/src/objects.js';
import type { Pool } from 'pg';
import { createService } from '../packages/server/index.js';
import { register } from '../services/media/src/routes.js';
import { demoAccess, demoToken } from '../services/media/src/demo.js';

// Exercise real file storage and PostgreSQL locks using only isolated test rows.
describe.skipIf(process.env.MEDIA_DB_TEST !== '1')('Media upload PostgreSQL invariants', () => {
  const pool = createMediaPool();
  const user = randomUUID();
  const organizationId = randomUUID();
  const context = { region: 'IN', organizationId };
  const scope = { type: 'organization' as const, id: organizationId };
  const groups: string[] = [];

  const group = () => {
    const value = randomUUID();
    groups.push(value);
    return value;
  };

  const policies = new PolicyStore(pool);
  const limits = { enabled: true, imageMaxBytes: 100, groupStorageMaxBytes: 1000 };
  const jpeg = Buffer.from('ffd8ff010203', 'hex');
  const input = { contentType: 'image/jpeg' as const, bytes: jpeg.length };
  let root: string;
  let objects: FilePrivateObjects;
  let uploads: UploadStore;
  const store = new ReservationStore(pool);
  const reserve = (id: string) => store.reserve(user, id, randomUUID(), input, context);

  const objectKey = (group: string, photo: string) =>
    `private/groups/${group}/photos/${photo}/original`;

  const totals = async (id: string) =>
    (
      await pool.query('SELECT used_bytes, reserved_bytes FROM media.albums WHERE group_id=$1', [
        id,
      ])
    ).rows[0];

  const events = async (photo: string) =>
    (
      await pool.query(
        "SELECT event FROM media.outbox WHERE event->>'type'='photo.submitted' AND event->'data'->>'photoId'=$1",
        [photo],
      )
    ).rows;

  beforeAll(async () => {
    expect((await pool.query('SELECT current_database() AS name')).rows[0].name).toBe(
      'circleup_media',
    );

    root = await mkdtemp(join(tmpdir(), 'circleup-upload-db-'));
    objects = new FilePrivateObjects(root);
    uploads = new UploadStore(pool, objects);
    await uploads.ready();
    const current = await policies.read(scope);

    await policies.update(
      user,
      randomUUID(),
      { scope, expectedVersion: current.version, values: limits, reason: 'Isolated upload test' },
      'upload-test',
    );
  });

  afterAll(async () => {
    try {
      await pool.query('DELETE FROM media.completion_receipts WHERE actor_id=$1', [user]);

      await pool.query(
        "DELETE FROM media.outbox WHERE event->'data'->>'groupId'=ANY($1::text[]) OR event->'data'->>'scopeId'=$2 OR event->'data'->>'policyId' IN (SELECT id::text FROM media.policies WHERE scope_id=$2)",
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
      await pool.end();
      if (root) await rm(root, { recursive: true, force: true });
    }
  });

  it('concurrent upload/completion retries move quota once and create one schema-valid job', async () => {
    const id = group();
    const grant = await reserve(id);

    await Promise.all(
      Array.from({ length: 8 }, () =>
        uploads.upload(
          user,
          id,
          grant.photoId,
          grant.uploadToken,
          input.contentType,
          jpeg,
          context,
        ),
      ),
    );

    const key = randomUUID();

    const responses = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        uploads.complete(
          user,
          id,
          grant.photoId,
          i < 5 ? key : randomUUID(),
          context,
          'retry-test',
        ),
      ),
    );

    expect(
      responses.every(value => value.id === grant.photoId && value.status === 'submitted'),
    ).toBe(true);

    expect(await totals(id)).toEqual({ used_bytes: '6', reserved_bytes: '0' });
    const jobs = await events(grant.photoId);
    expect(jobs).toHaveLength(1);
    const ajv = new Ajv({ strict: false });
    addFormats(ajv);

    const validate = ajv.compile(
      JSON.parse(readFileSync('docs v2/valkey-events.schema.json', 'utf8')),
    );

    expect(validate(jobs[0].event), JSON.stringify(validate.errors)).toBe(true);
    const other = await reserve(id);

    await expect(
      uploads.complete(user, id, other.photoId, key, context, 'changed-photo'),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_MISMATCH' });
  });

  it('rejects wrong callers, grants, type, byte count and changed originals without changing quota', async () => {
    const id = group();
    const grant = await reserve(id);

    await expect(
      uploads.upload(
        randomUUID(),
        id,
        grant.photoId,
        grant.uploadToken,
        input.contentType,
        jpeg,
        context,
      ),
    ).rejects.toMatchObject({ status: 404 });

    await expect(
      uploads.upload(user, id, grant.photoId, 'wrong-token', input.contentType, jpeg, context),
    ).rejects.toMatchObject({ status: 403 });

    await expect(
      uploads.upload(
        user,
        id,
        grant.photoId,
        grant.uploadToken,
        input.contentType,
        jpeg.subarray(0, 4),
        context,
      ),
    ).rejects.toMatchObject({ code: 'UPLOAD_SIZE_MISMATCH' });

    await expect(
      uploads.upload(
        user,
        id,
        grant.photoId,
        grant.uploadToken,
        input.contentType,
        Buffer.alloc(6),
        context,
      ),
    ).rejects.toMatchObject({ status: 415 });

    await expect(
      uploads.complete(user, id, grant.photoId, randomUUID(), context, 'no-upload'),
    ).rejects.toMatchObject({ code: 'UPLOAD_REQUIRED' });

    await uploads.upload(
      user,
      id,
      grant.photoId,
      grant.uploadToken,
      input.contentType,
      jpeg,
      context,
    );

    await expect(
      uploads.upload(
        user,
        id,
        grant.photoId,
        grant.uploadToken,
        input.contentType,
        Buffer.from('ffd8ff999999', 'hex'),
        context,
      ),
    ).rejects.toMatchObject({ code: 'UPLOAD_MISMATCH' });

    expect(await totals(id)).toEqual({ used_bytes: '0', reserved_bytes: '6' });
    expect(await events(grant.photoId)).toHaveLength(0);
  });

  it('restores quota once after expiry and retries failed private-object cleanup after restart', async () => {
    const id = group();
    let clock = new Date();
    const timed = new ReservationStore(pool, undefined, () => clock, 1000);
    const grant = await timed.reserve(user, id, randomUUID(), input, context);

    await uploads.upload(
      user,
      id,
      grant.photoId,
      grant.uploadToken,
      input.contentType,
      jpeg,
      context,
    );

    clock = new Date(clock.getTime() + 1001);
    await timed.expireReservations(id);
    await timed.expireReservations(id);

    const remove = vi
      .spyOn(objects, 'remove')
      .mockRejectedValueOnce(new Error('Temporary private storage failure'));

    await expect(uploads.cleanupExpired(id)).rejects.toThrow(
      'Expired private object cleanup failed',
    );

    remove.mockRestore();
    const restarted = new UploadStore(pool, new FilePrivateObjects(root), () => clock);
    await restarted.cleanupExpired(id);
    await restarted.cleanupExpired(id);
    expect(await objects.read(objectKey(id, grant.photoId))).toBeUndefined();
    expect(await totals(id)).toEqual({ used_bytes: '0', reserved_bytes: '0' });

    await expect(
      restarted.complete(user, id, grant.photoId, randomUUID(), context, 'expired'),
    ).rejects.toMatchObject({ code: 'RESERVATION_EXPIRED' });
  });

  it('rolls back completion, quota and receipt when the outbox insert fails; retry succeeds', async () => {
    const id = group();
    const grant = await reserve(id);
    const key = randomUUID();

    await uploads.upload(
      user,
      id,
      grant.photoId,
      grant.uploadToken,
      input.contentType,
      jpeg,
      context,
    );

    const realConnect = pool.connect.bind(pool);

    const broken = {
      connect: async () => {
        const client = await realConnect();
        const query = client.query.bind(client);
        return {
          release: () => client.release(),
          query: (text: string, values?: unknown[]) => {
            if (text.startsWith('INSERT INTO media.outbox'))
              throw new Error('Injected outbox failure');
            return query(text, values);
          },
        };
      },
    } as unknown as Pool;

    await expect(
      new UploadStore(broken, objects).complete(user, id, grant.photoId, key, context, 'rollback'),
    ).rejects.toThrow('Injected outbox failure');

    expect(await totals(id)).toEqual({ used_bytes: '0', reserved_bytes: '6' });

    expect(
      (
        await pool.query(
          'SELECT * FROM media.completion_receipts WHERE actor_id=$1 AND idempotency_key=$2',
          [user, key],
        )
      ).rowCount,
    ).toBe(0);

    expect(await events(grant.photoId)).toHaveLength(0);
    await uploads.complete(user, id, grant.photoId, key, context, 'retry');
    expect(await events(grant.photoId)).toHaveLength(1);
  });

  it('rechecks current policy and detects missing originals before enqueueing', async () => {
    const id = group();
    const grant = await reserve(id);

    await uploads.upload(
      user,
      id,
      grant.photoId,
      grant.uploadToken,
      input.contentType,
      jpeg,
      context,
    );

    await policies.update(
      user,
      randomUUID(),
      {
        scope,
        expectedVersion: (await policies.read(scope)).version,
        values: { ...limits, enabled: false },
        reason: 'Disable during upload test',
      },
      'disabled-test',
    );

    await expect(
      uploads.complete(user, id, grant.photoId, randomUUID(), context, 'disabled'),
    ).rejects.toMatchObject({ code: 'MEDIA_DISABLED' });

    await policies.update(
      user,
      randomUUID(),
      {
        scope,
        expectedVersion: (await policies.read(scope)).version,
        values: { ...limits, imageMaxBytes: 5 },
        reason: 'Lower image limit for test',
      },
      'size-test',
    );

    await expect(
      uploads.upload(user, id, grant.photoId, grant.uploadToken, input.contentType, jpeg, context),
    ).rejects.toMatchObject({ status: 413 });

    await expect(
      uploads.complete(user, id, grant.photoId, randomUUID(), context, 'too-large'),
    ).rejects.toMatchObject({ code: 'IMAGE_POLICY_CHANGED' });

    await policies.update(
      user,
      randomUUID(),
      {
        scope,
        expectedVersion: (await policies.read(scope)).version,
        values: limits,
        reason: 'Restore isolated test limits',
      },
      'restore-test',
    );

    await objects.remove(objectKey(id, grant.photoId));

    await expect(
      uploads.complete(user, id, grant.photoId, randomUUID(), context, 'missing'),
    ).rejects.toMatchObject({ code: 'UPLOAD_INCOMPLETE' });

    expect(await totals(id)).toEqual({ used_bytes: '0', reserved_bytes: '6' });
  });

  it('recovers an object written before a lost DB response and does not enqueue after a storage failure', async () => {
    const id = group();
    const grant = await reserve(id);
    await objects.put(objectKey(id, grant.photoId), jpeg);

    const failed = vi
      .spyOn(objects, 'put')
      .mockRejectedValueOnce(new Error('Storage is unavailable'));

    await expect(
      uploads.upload(user, id, grant.photoId, grant.uploadToken, input.contentType, jpeg, context),
    ).rejects.toThrow('Storage is unavailable');

    failed.mockRestore();

    await expect(
      uploads.complete(user, id, grant.photoId, randomUUID(), context, 'not-yet-uploaded'),
    ).rejects.toMatchObject({ code: 'UPLOAD_REQUIRED' });

    await new UploadStore(pool, new FilePrivateObjects(root)).upload(
      user,
      id,
      grant.photoId,
      grant.uploadToken,
      input.contentType,
      jpeg,
      context,
    );

    await uploads.complete(user, id, grant.photoId, randomUUID(), context, 'recovered');
    expect(await events(grant.photoId)).toHaveLength(1);
  });

  it('runs the HTTP reserve/upload/complete flow against PostgreSQL and denies a revoked member retry', async () => {
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('NODE_ENV', 'test');
    const id = group();
    let active = true;

    const access = {
      ...demoAccess,
      authenticate: async (authorization?: string) => {
        await demoAccess.authenticate(authorization);
        return user;
      },
      membership: async () => ({
        active,
        role: 'member' as const,
        groupFeaturesAvailable: true,
        ...context,
      }),
    };

    const app = createService('media', app => register(app, { store, policies, uploads, access }));
    const headers = { authorization: `Bearer ${demoToken}`, 'idempotency-key': randomUUID() };

    try {
      const reserved = await app.inject({
        method: 'POST',
        url: `/v1/groups/${id}/photos`,
        headers,
        payload: input,
      });

      expect(reserved.statusCode).toBe(201);
      const grant = reserved.json();

      expect(
        (
          await app.inject({
            method: 'PUT',
            url: grant.uploadUrl,
            headers: {
              authorization: headers.authorization,
              'upload-token': grant.uploadToken,
              'content-type': input.contentType,
            },
            payload: jpeg,
          })
        ).statusCode,
      ).toBe(204);

      const complete = {
        method: 'POST' as const,
        url: `/v1/groups/${id}/photos/${grant.photoId}/complete`,
        headers,
      };

      expect((await app.inject(complete)).statusCode).toBe(202);
      expect((await app.inject(complete)).statusCode).toBe(202);
      active = false;
      expect((await app.inject(complete)).statusCode).toBe(404);
      expect(await events(grant.photoId)).toHaveLength(1);
      expect((await app.inject('/readyz')).statusCode).toBe(200);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });
});
