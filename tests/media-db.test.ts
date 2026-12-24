import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMediaPool } from '../services/media/src/database.js';
import { ReservationStore } from '../services/media/src/reservations.js';
import { PolicyStore, type MediaPolicy, type Scope } from '../services/media/src/policies.js';
import { lockPolicies, transaction } from '../services/media/src/transaction.js';
import type { Pool } from 'pg';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { readFileSync } from 'node:fs';
import { createService } from '../packages/server/index.js';
import { register } from '../services/media/src/routes.js';
import { demoAccess, demoAdminToken, demoToken } from '../services/media/src/demo.js';
import { MediaError } from '../services/media/src/errors.js';

// Opt-in integration checks use temporary rows, never truncate existing data.
describe.skipIf(process.env.MEDIA_DB_TEST !== '1')('Media PostgreSQL invariants', () => {
  const pool = createMediaPool();
  const groups: string[] = [];
  const user = randomUUID();
  const organizations = [randomUUID()];
  const policy = { region: 'IN', organizationId: organizations[0] };
  const limits = { enabled: true, imageMaxBytes: 10_000_000, groupStorageMaxBytes: 20_000_000 };
  const policies = new PolicyStore(pool);

  const newScope = (): Scope => {
    const id = randomUUID();
    organizations.push(id);
    return { type: 'organization', id };
  };

  const edit = (
    scope: Scope,
    values: MediaPolicy,
    expectedVersion = 'v1',
    receipt = randomUUID(),
  ) =>
    policies.update(
      user,
      receipt,
      { scope, expectedVersion, values, reason: 'Isolated database test' },
      'media-db-test',
    );

  const photo = { bytes: 10_000_000, contentType: 'image/jpeg' as const };

  const group = () => {
    const id = randomUUID();
    groups.push(id);
    return id;
  };

  const key = () => randomUUID();
  const store = new ReservationStore(pool);

  beforeAll(async () => {
    const result = await pool.query('SELECT current_database() AS name');
    expect(result.rows[0].name).toBe('circleup_media');
    await store.ready();
    await edit({ type: 'organization', id: organizations[0] }, limits);
  });

  afterAll(async () => {
    try {
      await pool.query('DELETE FROM media.photo_reservations WHERE group_id = ANY($1::uuid[])', [
        groups,
      ]);

      await pool.query('DELETE FROM media.albums WHERE group_id = ANY($1::uuid[])', [groups]);

      await pool.query(
        `DELETE FROM media.outbox WHERE event->'data'->>'policyId' IN
        (SELECT id::text FROM media.policies WHERE scope_type = 'organization' AND scope_id = ANY($1::text[]))`,
        [organizations],
      );

      await pool.query(
        `DELETE FROM media.policy_audit WHERE policy_id IN
        (SELECT id FROM media.policies WHERE scope_type = 'organization' AND scope_id = ANY($1::text[]))`,
        [organizations],
      );

      await pool.query('DELETE FROM media.policy_receipts WHERE actor_id = $1', [user]);

      await pool.query(
        "DELETE FROM media.policies WHERE scope_type = 'organization' AND scope_id = ANY($1::text[])",
        [organizations],
      );
    } finally {
      await pool.end();
    }
  });

  it('allows only two simultaneous 10 MB reservations within a 20 MB group quota', async () => {
    const id = group();

    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => store.reserve(user, id, key(), photo, policy)),
    );

    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(2);

    for (const result of results) {
      if (result.status === 'rejected') expect(result.reason.code).toBe('QUOTA_EXCEEDED');
    }

    const row = (
      await pool.query('SELECT reserved_bytes FROM media.albums WHERE group_id = $1', [id])
    ).rows[0];

    expect(row.reserved_bytes).toBe('20000000');
  });

  it('retries concurrently without duplicate quota or objects; rejects a changed payload or group', async () => {
    const id = group();
    const idem = key();

    const results = await Promise.all(
      Array.from({ length: 8 }, () => store.reserve(user, id, idem, photo, policy)),
    );

    expect(new Set(results.map(result => result.photoId)).size).toBe(1);
    expect(new Set(results.map(result => result.uploadToken)).size).toBe(1);

    await expect(
      store.reserve(user, id, idem, { ...photo, bytes: 1 }, policy),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_MISMATCH' });

    await expect(store.reserve(user, group(), idem, photo, policy)).rejects.toMatchObject({
      code: 'IDEMPOTENCY_MISMATCH',
    });

    const row = (
      await pool.query('SELECT reserved_bytes FROM media.albums WHERE group_id = $1', [id])
    ).rows[0];

    expect(row.reserved_bytes).toBe('10000000');

    const objects = await pool.query(
      'SELECT object_key FROM media.photo_reservations WHERE group_id = $1',
      [id],
    );

    expect(objects.rows).toEqual([
      { object_key: `private/groups/${id}/photos/${results[0].photoId}/original` },
    ]);
  });

  it('rejects oversized images before allocating any quota', async () => {
    const id = group();

    await expect(
      store.reserve(user, id, key(), { ...photo, bytes: 10_000_001 }, policy),
    ).rejects.toMatchObject({ status: 413 });

    expect(
      (await pool.query('SELECT * FROM media.albums WHERE group_id = $1', [id])).rowCount,
    ).toBe(0);
  });

  it('expires reservations and restores quota exactly once, including after recreating the store', async () => {
    const id = group();
    let clock = new Date();
    const timed = new ReservationStore(pool, undefined, () => clock, 1000);
    const idem = key();
    await timed.reserve(user, id, idem, photo, policy);
    clock = new Date(clock.getTime() + 1001);
    const restarted = new ReservationStore(pool, undefined, () => clock, 1000);
    await restarted.expireReservations(id);
    await restarted.expireReservations(id);

    await expect(restarted.reserve(user, id, idem, photo, policy)).rejects.toMatchObject({
      code: 'RESERVATION_EXPIRED',
    });

    await restarted.reserve(user, id, key(), photo, policy);

    const row = (
      await pool.query('SELECT reserved_bytes FROM media.albums WHERE group_id = $1', [id])
    ).rows[0];

    expect(row.reserved_bytes).toBe('10000000');
  });

  it('reclaims quota that expires while waiting for the album lock and starts a fresh TTL', async () => {
    const id = group();
    const startedAt = new Date();
    let clock = startedAt;
    const ttlMs = 1000;
    const timed = new ReservationStore(pool, undefined, () => clock, ttlMs);
    const first = await timed.reserve(user, id, key(), photo, policy);
    const second = await timed.reserve(user, id, key(), photo, policy);
    const blocker = await pool.connect();

    await blocker.query('BEGIN');

    try {
      await blocker.query('SELECT group_id FROM media.albums WHERE group_id = $1 FOR UPDATE', [id]);
      const { pid } = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows[0];

      // Convert rejection to a value so a failing assertion cannot leave an
      // unhandled promise while the blocked transaction is being released.
      const waiting = timed.reserve(user, id, key(), photo, policy).then(
        upload => ({ upload }),
        error => ({ error }),
      );

      try {
        await vi.waitFor(
          async () => {
            const blocked = await pool.query(
              `SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))`,
              [pid],
            );

            expect(blocked.rowCount).toBe(1);
          },
          { timeout: 3000 },
        );

        // No wall-clock sleep: move past expiry only after PostgreSQL proves
        // the reservation request is waiting on the held album row.
        clock = new Date(startedAt.getTime() + ttlMs + 1);
        await blocker.query('COMMIT');
        const outcome = await waiting;
        if ('error' in outcome) throw outcome.error;
        expect(outcome.upload.expiresAt).toBe(new Date(clock.getTime() + ttlMs).toISOString());

        const album = await pool.query(
          'SELECT reserved_bytes FROM media.albums WHERE group_id = $1',
          [id],
        );

        expect(album.rows[0].reserved_bytes).toBe('10000000');

        const expired = await pool.query(
          `SELECT status, storage_cleanup_pending FROM media.photo_reservations
          WHERE id = ANY($1::uuid[])`,
          [[first.photoId, second.photoId]],
        );

        expect(expired.rows).toEqual([
          { status: 'expired', storage_cleanup_pending: true },
          { status: 'expired', storage_cleanup_pending: true },
        ]);
      } finally {
        await blocker.query('ROLLBACK');
        await waiting;
      }
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
  });

  it('counts existing used bytes and rolls back failed allocations', async () => {
    const id = group();
    await pool.query('INSERT INTO media.albums(group_id, used_bytes) VALUES ($1, 15000000)', [id]);

    await expect(store.reserve(user, id, key(), photo, policy)).rejects.toMatchObject({
      code: 'QUOTA_EXCEEDED',
    });

    const row = (
      await pool.query('SELECT reserved_bytes FROM media.albums WHERE group_id = $1', [id])
    ).rows[0];

    expect(row.reserved_bytes).toBe('0');
  });

  it('rolls back quota and the idempotency claim if private key creation fails', async () => {
    const id = group();
    const idem = key();

    const failing = new ReservationStore(pool, {
      key: () => {
        throw new Error('Storage adapter failed');
      },
    });

    await expect(failing.reserve(user, id, idem, photo, policy)).rejects.toThrow(
      'Storage adapter failed',
    );

    expect(
      (await pool.query('SELECT * FROM media.albums WHERE group_id = $1', [id])).rowCount,
    ).toBe(0);

    await store.reserve(user, id, idem, photo, policy);

    const row = (
      await pool.query('SELECT reserved_bytes FROM media.albums WHERE group_id = $1', [id])
    ).rows[0];

    expect(row.reserved_bytes).toBe('10000000');
  });

  it('reclaims expired quota during a new reservation before the cleanup timer runs', async () => {
    const id = group();
    let clock = new Date();
    const timed = new ReservationStore(pool, undefined, () => clock, 1000);
    await timed.reserve(user, id, key(), photo, policy);
    await timed.reserve(user, id, key(), photo, policy);
    clock = new Date(clock.getTime() + 1001);
    await timed.reserve(user, id, key(), photo, policy);

    const row = (
      await pool.query('SELECT reserved_bytes FROM media.albums WHERE group_id = $1', [id])
    ).rows[0];

    expect(row.reserved_bytes).toBe('10000000');
  });

  it('commits one policy edit, audit and schema-valid event across concurrent retries', async () => {
    const scope = newScope();
    const receipt = key();

    const results = await Promise.all(
      Array.from({ length: 6 }, () => edit(scope, limits, 'v1', receipt)),
    );

    expect(new Set(results.map(view => view.version)).size).toBe(1);
    expect(await policies.read(scope)).toEqual(results[0]);

    const rows = await pool.query(
      `SELECT p.id, a.actor_id, a.reason, a.after_values, o.event
      FROM media.policies p JOIN media.policy_audit a ON a.policy_id = p.id
      JOIN media.outbox o ON o.event->'data'->>'policyId' = p.id::text WHERE p.scope_id = $1`,
      ['id' in scope ? scope.id : ''],
    );

    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].actor_id).toBe(user);
    expect(rows.rows[0].after_values).toEqual(results[0]);
    const ajv = new Ajv({ strict: false });
    addFormats(ajv);

    const validate = ajv.compile(
      JSON.parse(readFileSync('docs v2/valkey-events.schema.json', 'utf8')),
    );

    expect(validate(rows.rows[0].event), JSON.stringify(validate.errors)).toBe(true);

    await expect(
      edit(scope, { ...limits, enabled: false }, results[0].version, receipt),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_MISMATCH' });
  });

  it('restores an earlier scoped revision as a new revision without crossing scopes', async () => {
    const scope = newScope();
    const first = await edit(scope, limits);
    const second = await edit(scope, { ...limits, enabled: false }, first.version);
    const key = randomUUID();

    const restored = await policies.rollback(
      user,
      key,
      scope,
      Number(first.version.slice(1)),
      second.version,
      'Restore',
      'media-db-test',
    );

    expect(restored.values).toEqual(limits);
    expect(restored.version).not.toBe(first.version);

    expect(
      await policies.rollback(
        user,
        key,
        scope,
        Number(first.version.slice(1)),
        second.version,
        'Restore',
        'media-db-test',
      ),
    ).toEqual(restored);

    const history = await policies.history(scope);

    expect(history.items.map(row => row.after.version)).toEqual([
      restored.version,
      second.version,
      first.version,
    ]);

    await expect(
      policies.rollback(
        user,
        randomUUID(),
        newScope(),
        Number(first.version.slice(1)),
        restored.version,
        'Denied',
        'media-db-test',
      ),
    ).rejects.toMatchObject({ status: 404 });

    await expect(
      policies.update(
        user,
        randomUUID(),
        { scope, expectedVersion: first.version, values: limits, reason: 'Stale' },
        'media-db-test',
        true,
      ),
    ).rejects.toMatchObject({ status: 412 });
  });

  it('allows only one concurrent edit of the same version', async () => {
    const scope = newScope();

    const results = await Promise.allSettled([
      edit(scope, limits),
      edit(scope, { ...limits, enabled: false }),
    ]);

    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);

    expect(results.find(result => result.status === 'rejected')).toMatchObject({
      reason: { code: 'VERSION_CONFLICT' },
    });
  });

  it('enforces committed disabled, size and lowered quota policies without erasing usage', async () => {
    const scope = newScope();
    if (scope.type !== 'organization') throw new Error('Expected organization');
    const context = { region: 'IN', organizationId: scope.id };
    const id = group();
    const initial = await edit(scope, limits);
    const idem = key();
    await store.reserve(user, id, idem, photo, context);
    const disabled = await edit(scope, { ...limits, enabled: false }, initial.version);

    await expect(store.reserve(user, id, idem, photo, context)).rejects.toMatchObject({
      code: 'MEDIA_DISABLED',
    });

    const small = await edit(scope, { ...limits, imageMaxBytes: 1 }, disabled.version);

    await expect(store.reserve(user, id, key(), photo, context)).rejects.toMatchObject({
      status: 413,
    });

    await edit(scope, { ...limits, groupStorageMaxBytes: 1 }, small.version);

    await expect(
      store.reserve(user, id, key(), { ...photo, bytes: 1 }, context),
    ).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });

    expect(
      (await pool.query('SELECT reserved_bytes FROM media.albums WHERE group_id = $1', [id]))
        .rows[0].reserved_bytes,
    ).toBe('10000000');
  });

  it('resolves individual organization keys over region and global values', async () => {
    const scope = newScope();
    if (scope.type !== 'organization') throw new Error('Expected organization');

    // A sparse test override exercises inheritance without modifying shared
    // global or real regional configuration in the developer database.
    await pool.query(
      `INSERT INTO media.policies (id, scope_type, scope_id, revision, enabled)
      VALUES ($1,'organization',$2,1,true)`,
      [randomUUID(), scope.id],
    );

    const global = await policies.read({ type: 'global' });

    const effective = await transaction(pool, async client => {
      await lockPolicies(client);
      return policies.effective(client, { region: 'IN', organizationId: scope.id });
    });

    const region = await policies.read({ type: 'region', id: 'IN' });
    expect(effective).toEqual({ ...global.values, ...region.values, enabled: true });
  });

  it('rolls back policy, audit and receipt if the outbox insert fails', async () => {
    const scope = newScope();

    // Inject only a persistence failure; all earlier SQL runs against PostgreSQL
    // so this proves rollback rather than a mocked transaction sequence.
    const failingPool = {
      connect: async () => {
        const client = await pool.connect();
        return {
          release: () => client.release(),
          query: (sql: string, args?: unknown[]) => {
            if (sql.startsWith('INSERT INTO media.outbox'))
              throw new Error('Injected outbox failure');
            return client.query(sql, args);
          },
        };
      },
    } as unknown as Pool;

    const receipt = key();

    await expect(
      new PolicyStore(failingPool).update(
        user,
        receipt,
        { scope, expectedVersion: 'v1', values: limits, reason: 'Rollback test' },
        'media-db-test',
      ),
    ).rejects.toThrow('Injected outbox failure');

    expect((await policies.read(scope)).version).toBe('v1');

    expect(
      (
        await pool.query(
          'SELECT 1 FROM media.policy_receipts WHERE actor_id = $1 AND idempotency_key = $2',
          [user, receipt],
        )
      ).rowCount,
    ).toBe(0);
  });

  it('serves scoped HTTP edits and enforces their stored policy on reservations', async () => {
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('NODE_ENV', 'test');
    const scope = newScope();
    if (scope.type !== 'organization') throw new Error('Expected organization');
    const id = group();

    const access = {
      ...demoAccess,
      // Identity fixtures remain explicit; use the suite actor for isolated
      // receipt cleanup rather than persisting a shared demonstration identity.
      authenticate: async (authorization?: string) => {
        await demoAccess.authenticate(authorization);
        return user;
      },
      authorizeAdmin: async (_actor: string, requested: Scope) => {
        if (requested.type !== 'organization' || requested.id !== scope.id)
          throw new MediaError(403, 'SCOPE_DENIED', 'Scope denied');
      },
      membership: async (_actor: string, groupId: string) => ({
        active: groupId === id,
        role: 'member' as const,
        groupFeaturesAvailable: true,
        region: 'IN',
        organizationId: scope.id,
      }),
    };

    const app = createService('media', app => register(app, { store, policies, access }));

    try {
      const headers = { authorization: `Bearer ${demoAdminToken}`, 'idempotency-key': key() };

      const payload = {
        scope,
        expectedVersion: 'v1',
        values: limits,
        reason: 'HTTP integration test',
      };

      const saved = (
        await app.inject({ method: 'PUT', url: '/v1/admin/policies/media', headers, payload })
      ).json();

      const current = await app.inject({
        url: `/v1/admin/policies/media?scopeType=organization&scopeId=${scope.id}`,
        headers,
      });

      expect(current.statusCode).toBe(200);
      expect(current.json().values).toEqual(limits);

      expect(
        (await app.inject({ url: '/v1/admin/policies/media?scopeType=global', headers }))
          .statusCode,
      ).toBe(403);

      const reservation = {
        method: 'POST' as const,
        url: `/v1/groups/${id}/photos`,
        headers: { authorization: `Bearer ${demoToken}`, 'idempotency-key': key() },
        payload: photo,
      };

      expect((await app.inject(reservation)).statusCode).toBe(201);

      const disabled = await app.inject({
        method: 'PUT',
        url: '/v1/admin/policies/media',
        headers: { ...headers, 'idempotency-key': key() },
        payload: {
          ...payload,
          expectedVersion: saved.version,
          values: { ...limits, enabled: false },
        },
      });

      expect(disabled.statusCode).toBe(200);
      expect((await app.inject(reservation)).json().code).toBe('MEDIA_DISABLED');
      // Policy/reservation adapters alone no longer establish upload readiness.
      expect((await app.inject('/readyz')).statusCode).toBe(503);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });
});
