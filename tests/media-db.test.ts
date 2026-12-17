import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMediaPool } from '../services/media/src/database.js';
import { ReservationStore } from '../services/media/src/reservations.js';

// Opt-in integration checks use temporary rows, never truncate existing data.
describe.skipIf(process.env.MEDIA_DB_TEST !== '1')('Media PostgreSQL invariants', () => {
  const pool = createMediaPool();
  const groups: string[] = [];
  const user = randomUUID();
  const policy = { imageMaxBytes: 10_000_000, groupStorageMaxBytes: 20_000_000 };
  const photo = { bytes: 10_000_000, contentType: 'image/jpeg' as const };
  const group = () => { const id = randomUUID(); groups.push(id); return id; };
  const key = () => randomUUID();
  const store = new ReservationStore(pool);

  beforeAll(async () => {
    const result = await pool.query('SELECT current_database() AS name');
    expect(result.rows[0].name).toBe('circleup_media');
    await store.ready();
  });
  afterAll(async () => {
    try {
      await pool.query('DELETE FROM media.photo_reservations WHERE group_id = ANY($1::uuid[])', [groups]);
      await pool.query('DELETE FROM media.albums WHERE group_id = ANY($1::uuid[])', [groups]);
    } finally { await pool.end(); }
  });

  it('allows only two simultaneous 10 MB reservations within a 20 MB group quota', async () => {
    const id = group();
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => store.reserve(user, id, key(), photo, policy)));
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(2);
    for (const result of results) {
      if (result.status === 'rejected') expect(result.reason.code).toBe('QUOTA_EXCEEDED');
    }
    const row = (await pool.query('SELECT reserved_bytes FROM media.albums WHERE group_id = $1', [id])).rows[0];
    expect(row.reserved_bytes).toBe('20000000');
  });

  it('retries concurrently without duplicate quota or objects; rejects a changed payload or group', async () => {
    const id = group();
    const idem = key();
    const results = await Promise.all(Array.from({ length: 8 }, () => store.reserve(user, id, idem, photo, policy)));
    expect(new Set(results.map((result) => result.photoId)).size).toBe(1);
    expect(new Set(results.map((result) => result.uploadToken)).size).toBe(1);
    await expect(store.reserve(user, id, idem, { ...photo, bytes: 1 }, policy)).rejects.toMatchObject({ code: 'IDEMPOTENCY_MISMATCH' });
    await expect(store.reserve(user, group(), idem, photo, policy)).rejects.toMatchObject({ code: 'IDEMPOTENCY_MISMATCH' });
    const row = (await pool.query('SELECT reserved_bytes FROM media.albums WHERE group_id = $1', [id])).rows[0];
    expect(row.reserved_bytes).toBe('10000000');
    const objects = await pool.query('SELECT object_key FROM media.photo_reservations WHERE group_id = $1', [id]);
    expect(objects.rows).toEqual([{ object_key: `private/groups/${id}/photos/${results[0].photoId}/original` }]);
  });

  it('rejects oversized images before allocating any quota', async () => {
    const id = group();
    await expect(store.reserve(user, id, key(), { ...photo, bytes: 10_000_001 }, policy)).rejects.toMatchObject({ status: 413 });
    expect((await pool.query('SELECT * FROM media.albums WHERE group_id = $1', [id])).rowCount).toBe(0);
  });

  it('expires reservations and restores quota exactly once, including after recreating the store', async () => {
    const id = group();
    let clock = new Date();
    const timed = new ReservationStore(pool, undefined, () => clock, 1000);
    const idem = key();
    await timed.reserve(user, id, idem, photo, policy);
    clock = new Date(clock.getTime() + 1001);
    const restarted = new ReservationStore(pool, undefined, () => clock, 1000);
    await restarted.expireReservations();
    await restarted.expireReservations();
    await expect(restarted.reserve(user, id, idem, photo, policy)).rejects.toMatchObject({ code: 'RESERVATION_EXPIRED' });
    await restarted.reserve(user, id, key(), photo, policy);
    const row = (await pool.query('SELECT reserved_bytes FROM media.albums WHERE group_id = $1', [id])).rows[0];
    expect(row.reserved_bytes).toBe('10000000');
  });

  it('counts existing used bytes and rolls back failed allocations', async () => {
    const id = group();
    await pool.query('INSERT INTO media.albums(group_id, used_bytes) VALUES ($1, 15000000)', [id]);
    await expect(store.reserve(user, id, key(), photo, policy)).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });
    const row = (await pool.query('SELECT reserved_bytes FROM media.albums WHERE group_id = $1', [id])).rows[0];
    expect(row.reserved_bytes).toBe('0');
  });

  it('rolls back quota and the idempotency claim if private key creation fails', async () => {
    const id = group();
    const idem = key();
    const failing = new ReservationStore(pool, { key: () => { throw new Error('Storage adapter failed'); } });
    await expect(failing.reserve(user, id, idem, photo, policy)).rejects.toThrow('Storage adapter failed');
    expect((await pool.query('SELECT * FROM media.albums WHERE group_id = $1', [id])).rowCount).toBe(0);
    await store.reserve(user, id, idem, photo, policy);
    const row = (await pool.query('SELECT reserved_bytes FROM media.albums WHERE group_id = $1', [id])).rows[0];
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
    const row = (await pool.query('SELECT reserved_bytes FROM media.albums WHERE group_id = $1', [id])).rows[0];
    expect(row.reserved_bytes).toBe('10000000');
  });
});
