import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateEventEnvelope } from '../packages/events/contract.js';
import { migrateDomain } from '../packages/events/domain-migrate.js';
import { createService } from '../packages/server/index.js';
import type { LiveKit } from '../services/calls/src/livekit.js';
import type { Member, Membership } from '../services/calls/src/membership.js';
import { register } from '../services/calls/src/routes.js';
import { sweep } from '../services/calls/src/sweeper.js';

/** Build the synthetic user id that local mode gives to "Bearer local-N". */
const user = (n: number) => 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replaceAll('x', String(n));

describe.skipIf(!process.env.CALLS_TEST_URL)('Calls on PostgreSQL', () => {
  const schema = 'test_' + randomUUID().replaceAll('-', '');
  let db: pg.Pool;
  let app: FastifyInstance;

  // Fake LiveKit: room name to connected identities.
  const rooms = new Map<string, Set<string>>();
  const broken = { create: false, remove: false, delete: false, list: new Set<string>() };
  const fakeLiveKit: LiveKit = {
    /** Remember the new room, or fail on demand. */
    async createRoom(room) {
      if (broken.create) throw new Error('down');
      rooms.set(room, new Set());
    },
    /** Forget the room, or fail on demand. */
    async deleteRoom(room) {
      if (broken.delete) throw new Error('down');
      rooms.delete(room);
    },
    /** Report who is connected, or fail for chosen rooms. */
    async listParticipants(room) {
      if (broken.list.has(room)) throw new Error('down');
      return [...(rooms.get(room) ?? [])];
    },
    /** Disconnect one identity, or fail on demand. */
    async removeParticipant(room, identity) {
      if (broken.remove) throw new Error('down');
      rooms.get(room)?.delete(identity);
    },
    /** Return a synthetic grant with a fresh token. */
    async grant() {
      return {
        signalingUrl: 'ws://127.0.0.1:1',
        token: 'synthetic-' + randomUUID(),
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      };
    },
  };

  // Fake Groups: user 1 owns every group, users 2-8 are members, user 9 is an outsider.
  const removed = new Set<string>();
  let groupsDown = false;
  const fakeMembership: Membership = {
    /** Decide membership from the flags above, or fail like an outage. */
    async check(_groupId, userId): Promise<Member> {
      if (groupsDown) throw Object.assign(new Error('down'), { statusCode: 503 });

      return {
        active: userId !== user(9) && !removed.has(userId),
        role: userId === user(1) ? 2 : 1,
        groupFeaturesAvailable: true,
        region: 'IN',
      };
    },
    /** Nothing to release. */
    close() {},
  };

  /** Send one request as synthetic user N. */
  const call = async (
    n: number,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    payload?: object,
    key: string = randomUUID(),
  ) => {
    const response = await app.inject({
      method,
      url: '/v1/' + path,
      headers: { authorization: 'Bearer local-' + n, 'idempotency-key': key },
      payload,
    });

    return { status: response.statusCode, body: response.body ? response.json() : undefined };
  };

  /** Start a call in a new group and return its paths. */
  async function started(n = 1) {
    const groupId = randomUUID();
    const response = await call(n, 'POST', `groups/${groupId}/calls`, { mode: 'video' });
    expect(response.status).toBe(201);
    const id = response.body.id as string;

    return { groupId, id, path: `groups/${groupId}/calls/${id}` };
  }

  /** Read the stored status and end reason of a call. */
  const state = async (id: string) =>
    (await db.query('SELECT status,end_reason,room_deleted FROM calls WHERE id=$1', [id])).rows[0];

  /** Count the queued events of one type for a call. */
  const events = async (id: string, type: string) =>
    (await db.query(
      `SELECT count(*)::int AS n FROM call_event_outbox WHERE payload->>'type'=$2 AND payload->'data'->>'callId'=$1`,
      [id, type],
    )).rows[0].n;

  beforeAll(async () => {
    const url = new URL(process.env.CALLS_TEST_URL!);
    url.searchParams.set('options', '-c search_path=' + schema);
    vi.stubEnv('CALLS_DATABASE_URL', url.href);
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    db = new pg.Pool({ connectionString: url.href });
    await db.query('CREATE SCHEMA ' + schema);
    app = createService('calls', instance =>
      register(instance, { liveKit: fakeLiveKit, membership: fakeMembership, sweepMs: 0 }),
    );
    expect((await app.inject('/readyz')).statusCode).toBe(503);

    // The real migration runner applies the files, so its ledger path is covered too.
    vi.stubEnv('CALLS_DATABASE_NAME', (await db.query('SELECT current_database() AS n')).rows[0].n);
    await migrateDomain(db, 'calls');
    await migrateDomain(db, 'calls');
    expect((await db.query('SELECT count(*)::int AS n FROM calls_schema_migrations')).rows[0].n)
      .toBe(readdirSync('services/calls/migrations').length);
    expect((await app.inject('/readyz')).statusCode).toBe(200);
  }, 30000);

  beforeEach(() => {
    removed.clear();
    groupsDown = false;
    Object.assign(broken, { create: false, remove: false, delete: false });
    broken.list.clear();
  });

  afterAll(async () => {
    await app?.close();
    await db?.query('DROP SCHEMA ' + schema + ' CASCADE');
    await db?.end();
    vi.unstubAllEnvs();
  });

  it('runs start, join, leave and end', async () => {
    const { groupId, id, path } = await started(2);

    const view = await call(3, 'GET', `groups/${groupId}/calls/active`);
    expect(view.body).toEqual({
      id,
      mode: 'video',
      status: 'ringing',
      expiresAt: expect.any(String),
      startedBy: user(2),
      ringsUntil: expect.any(String),
      response: 'none',
      declinedCount: 0,
    });

    const grant = await call(2, 'POST', path + '/join');
    expect(grant.status).toBe(200);
    expect(Object.keys(grant.body).sort()).toEqual(['expiresAt', 'signalingUrl', 'token']);
    expect((await state(id)).status).toBe('ringing');
    expect((await call(3, 'POST', path + '/join')).status).toBe(200);
    expect((await state(id)).status).toBe('active');

    expect((await call(2, 'DELETE', path + '/participation')).status).toBe(204);
    expect((await call(2, 'DELETE', path + '/participation')).status).toBe(204);
    expect((await state(id)).status).toBe('active');
    expect((await call(3, 'DELETE', path + '/participation')).status).toBe(204);

    expect(await state(id)).toMatchObject({ status: 'ended', end_reason: 'empty', room_deleted: true });
    expect(rooms.has(id)).toBe(false);
    expect((await call(3, 'GET', `groups/${groupId}/calls/active`)).status).toBe(404);
    expect((await call(3, 'POST', path + '/join')).status).toBe(409);
    expect((await call(1, 'DELETE', path)).status).toBe(204);
    expect(await events(id, 'call.ringing')).toBe(1);
    expect(await events(id, 'call.ended')).toBe(1);
  });

  it('stops ringing one person after a decline and lets them change their mind', async () => {
    const { groupId, id, path } = await started(1);
    /** Read the call as one member sees it. */
    const seen = async (n: number) => (await call(n, 'GET', `groups/${groupId}/calls/active`)).body;
    await call(1, 'POST', path + '/join');
    expect(await events(id, 'call.changed')).toBe(1);

    // Several devices of one person may answer at the same moment.
    const answers = await Promise.all([1, 2, 3].map(() => call(2, 'POST', path + '/decline')));
    expect(answers.map(answer => answer.status)).toEqual([204, 204, 204]);
    expect(await events(id, 'call.changed')).toBe(2);
    expect(await seen(2)).toMatchObject({ response: 'declined', declinedCount: 1, status: 'ringing' });
    expect(await seen(3)).toMatchObject({ response: 'none', declinedCount: 1 });
    expect(await seen(1)).toMatchObject({ response: 'joined', declinedCount: 1 });

    expect((await call(1, 'POST', path + '/decline')).body.code).toBe('ALREADY_IN_CALL');
    expect((await call(9, 'POST', path + '/decline')).status).toBe(403);
    expect((await call(3, 'POST', `groups/${randomUUID()}/calls/${id}/decline`)).status).toBe(404);

    expect((await call(2, 'POST', path + '/join')).status).toBe(200);
    expect(await seen(2)).toMatchObject({ response: 'joined', declinedCount: 0, status: 'active' });
    await call(2, 'DELETE', path + '/participation');
    expect((await seen(2)).response).toBe('left');

    await call(1, 'DELETE', path);
    expect((await call(3, 'POST', path + '/decline')).status).toBe(204);
    expect(await events(id, 'call.changed')).toBe(3);
  });

  it('denies outsiders, removed members, other groups and missing tokens', async () => {
    const { groupId, id, path } = await started();

    expect((await call(9, 'POST', path + '/join')).status).toBe(403);
    expect((await call(9, 'GET', `groups/${groupId}/calls/active`)).body).toMatchObject({
      status: 403,
      code: 'MEMBERSHIP_REQUIRED',
      requestId: expect.any(String),
    });
    removed.add(user(2));
    expect((await call(2, 'POST', path + '/join')).status).toBe(403);
    expect((await call(3, 'POST', `groups/${randomUUID()}/calls/${id}/join`)).status).toBe(404);
    expect((await call(1, 'DELETE', `groups/${randomUUID()}/calls/${id}`)).status).toBe(404);
    expect((await app.inject(`/v1/groups/${groupId}/calls/active`)).statusCode).toBe(401);
    expect((await call(1, 'POST', `groups/${groupId}/calls`, { mode: 'screen' })).status).toBe(400);
    expect((await call(1, 'POST', path + '/join', undefined, 'short')).status).toBe(400);

    groupsDown = true;
    expect((await call(3, 'POST', path + '/join')).status).toBe(503);
  });

  it('allows one live call per group under concurrent starts', async () => {
    const groupId = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => call((i % 8) + 1, 'POST', `groups/${groupId}/calls`, { mode: 'audio' })),
    );

    expect(results.map(item => item.status).sort()).toEqual([201, ...Array(9).fill(409)]);
    expect((await db.query('SELECT count(*)::int AS n FROM calls WHERE group_id=$1', [groupId])).rows[0].n).toBe(1);
  });

  it('never exceeds the participant cap under concurrent joins', async () => {
    const { id, path } = await started();
    await db.query('UPDATE calls SET max_participants=3 WHERE id=$1', [id]);
    const results = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map(n => call(n, 'POST', path + '/join')));

    expect(results.filter(item => item.status === 200)).toHaveLength(3);
    expect(results.filter(item => item.body.code === 'CALL_FULL')).toHaveLength(5);
    const winner = results.findIndex(item => item.status === 200) + 1;
    expect((await call(winner, 'POST', path + '/join')).status).toBe(200);
    expect((await db.query('SELECT count(*)::int AS n FROM call_participants WHERE call_id=$1', [id])).rows[0].n).toBe(3);
  });

  it('replays retry keys and refuses a changed payload', async () => {
    const groupId = randomUUID();
    const key = randomUUID();
    const path = `groups/${groupId}/calls`;
    const [first, second] = await Promise.all([
      call(2, 'POST', path, { mode: 'audio' }, key),
      call(2, 'POST', path, { mode: 'audio' }, key),
    ]);

    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.body.id).toBe(first.body.id);
    expect(await events(first.body.id, 'call.ringing')).toBe(1);
    expect((await call(2, 'POST', path, { mode: 'video' }, key)).status).toBe(409);

    const joinKey = randomUUID();
    const join = `${path}/${first.body.id}/join`;
    const one = await call(2, 'POST', join, undefined, joinKey);
    const two = await call(2, 'POST', join, undefined, joinKey);
    expect(two.status).toBe(200);
    expect(two.body.token).not.toBe(one.body.token);

    const other = await started(2);
    expect((await call(2, 'POST', other.path + '/join', undefined, joinKey)).status).toBe(409);
    const stored = JSON.stringify((await db.query('SELECT * FROM call_receipts')).rows);
    expect(stored).not.toContain('synthetic-');
  });

  it('lets only the starter or the owner end a call', async () => {
    const first = await started(2);
    expect((await call(3, 'DELETE', first.path)).status).toBe(403);
    expect((await call(2, 'DELETE', first.path)).status).toBe(204);
    expect((await call(2, 'DELETE', first.path)).status).toBe(204);

    const second = await started(2);
    const both = await Promise.all([call(1, 'DELETE', second.path), call(2, 'DELETE', second.path)]);
    expect(both.map(item => item.status)).toEqual([204, 204]);
    expect(await events(second.id, 'call.ended')).toBe(1);
  });

  it('rolls back a start when the room cannot be created', async () => {
    const groupId = randomUUID();
    const key = randomUUID();
    broken.create = true;

    expect((await call(1, 'POST', `groups/${groupId}/calls`, { mode: 'audio' }, key)).status).toBe(503);
    expect((await db.query('SELECT 1 FROM calls WHERE group_id=$1', [groupId])).rowCount).toBe(0);
    expect((await db.query(`SELECT 1 FROM call_event_outbox WHERE payload->'data'->>'groupId'=$1`, [groupId])).rowCount).toBe(0);

    broken.create = false;
    expect((await call(1, 'POST', `groups/${groupId}/calls`, { mode: 'audio' }, key)).status).toBe(201);
  });

  it('ends expired and unanswered calls and survives one failing call', async () => {
    const expired = await started();
    const unanswered = await started();
    const answered = await started();
    const failing = await started();
    await call(1, 'POST', answered.path + '/join');
    await call(2, 'POST', answered.path + '/join');
    rooms.get(answered.id)!.add(user(1)).add(user(2));
    await db.query('UPDATE calls SET expires_at=now() WHERE id=$1', [expired.id]);
    await db.query(`UPDATE calls SET created_at=now()-interval '61 seconds' WHERE id=ANY($1)`, [[unanswered.id, answered.id]]);
    // The oldest call is swept first and its listing fails.
    await db.query(`UPDATE calls SET created_at=now()-interval '1 day',status='active' WHERE id=$1`, [failing.id]);
    broken.list.add(failing.id);

    await sweep(db, fakeLiveKit, fakeMembership);
    await sweep(db, fakeLiveKit, fakeMembership);

    expect(await state(expired.id)).toMatchObject({ status: 'ended', end_reason: 'expired', room_deleted: true });
    expect(await state(unanswered.id)).toMatchObject({ status: 'ended', end_reason: 'unanswered' });
    expect((await state(answered.id)).status).toBe('active');
    expect((await state(failing.id)).status).toBe('active');
    expect(await events(expired.id, 'call.ended')).toBe(1);
  });

  it('replaces an expired call that was not swept yet', async () => {
    const old = await started();
    await db.query('UPDATE calls SET expires_at=now() WHERE id=$1', [old.id]);
    const next = await call(2, 'POST', `groups/${old.groupId}/calls`, { mode: 'audio' });

    expect(next.status).toBe(201);
    expect(next.body.id).not.toBe(old.id);
    expect(await state(old.id)).toMatchObject({ status: 'ended', end_reason: 'expired', room_deleted: false });
    expect(await events(old.id, 'call.ended')).toBe(1);

    await sweep(db, fakeLiveKit, fakeMembership);
    expect((await state(old.id)).room_deleted).toBe(true);
    expect(await events(old.id, 'call.ended')).toBe(1);
  });

  it('sweeps calls and checks members in parallel within the limit', async () => {
    await db.query(`UPDATE calls SET status='ended',room_deleted=true WHERE status<>'ended'`);

    for (let index = 0; index < 12; index++) {
      const { path } = await started();
      await call(1, 'POST', path + '/join');
      await call(2, 'POST', path + '/join');
    }

    const running = { rooms: 0, roomPeak: 0, checks: 0, checkPeak: 0 };
    /** Wait briefly so that overlapping work can be counted. */
    const pause = () => new Promise(resolve => setTimeout(resolve, 30));

    await sweep(db, {
      ...fakeLiveKit,
      /** Count how many calls are being listed at the same time. */
      async listParticipants() {
        running.roomPeak = Math.max(running.roomPeak, ++running.rooms);
        await pause();
        running.rooms--;
        return [user(1), user(2)];
      },
    }, {
      ...fakeMembership,
      /** Count how many membership checks overlap. */
      async check(groupId, userId) {
        running.checkPeak = Math.max(running.checkPeak, ++running.checks);
        await pause();
        running.checks--;
        return fakeMembership.check(groupId, userId);
      },
    });

    expect(running.roomPeak).toBe(4);
    expect(running.checkPeak).toBeGreaterThan(4);
  });

  it('removes strangers, marks long-absent people and ends an empty call', async () => {
    const { id, path } = await started();
    await call(1, 'POST', path + '/join');
    await call(2, 'POST', path + '/join');
    rooms.get(id)!.add(user(1)).add(user(7));
    /** Count the people recorded as still in the call. */
    const present = async () =>
      (await db.query('SELECT user_id FROM call_participants WHERE call_id=$1 AND left_at IS NULL', [id])).rows;

    await sweep(db, fakeLiveKit, fakeMembership);
    expect([...rooms.get(id)!]).toEqual([user(1)]);
    expect(await present()).toHaveLength(2);

    await db.query(`UPDATE call_participants SET last_seen_at=now()-interval '31 seconds' WHERE call_id=$1`, [id]);
    await sweep(db, fakeLiveKit, fakeMembership);
    expect(await present()).toEqual([{ user_id: user(1) }]);

    rooms.get(id)!.clear();
    await db.query(`UPDATE call_participants SET last_seen_at=now()-interval '31 seconds' WHERE call_id=$1`, [id]);
    await sweep(db, fakeLiveKit, fakeMembership);
    expect(await state(id)).toMatchObject({ status: 'ended', end_reason: 'empty' });
    expect(await events(id, 'call.ended')).toBe(1);
  });

  it('removes lost members but keeps people during a Groups outage', async () => {
    const { id, path } = await started();
    await call(1, 'POST', path + '/join');
    await call(2, 'POST', path + '/join');
    rooms.get(id)!.add(user(1)).add(user(2));
    removed.add(user(2));

    groupsDown = true;
    await sweep(db, fakeLiveKit, fakeMembership);
    expect(rooms.get(id)!.size).toBe(2);

    groupsDown = false;
    await sweep(db, fakeLiveKit, fakeMembership);
    expect([...rooms.get(id)!]).toEqual([user(1)]);

    removed.add(user(1));
    await sweep(db, fakeLiveKit, fakeMembership);
    expect((await state(id)).status).toBe('ended');
  });

  it('retries failed removals and room deletions', async () => {
    const { id, path } = await started();
    await call(1, 'POST', path + '/join');
    await call(2, 'POST', path + '/join');
    rooms.get(id)!.add(user(1)).add(user(2));

    broken.remove = true;
    expect((await call(2, 'DELETE', path + '/participation')).status).toBe(204);
    expect(rooms.get(id)!.has(user(2))).toBe(true);
    broken.remove = false;
    await sweep(db, fakeLiveKit, fakeMembership);
    expect(rooms.get(id)!.has(user(2))).toBe(false);

    broken.delete = true;
    expect((await call(1, 'DELETE', path)).status).toBe(204);
    expect((await state(id)).room_deleted).toBe(false);
    broken.delete = false;
    await sweep(db, fakeLiveKit, fakeMembership);
    expect((await state(id)).room_deleted).toBe(true);
    expect(rooms.has(id)).toBe(false);
  });

  it('applies scoped policy with versions, retries and competing writes', async () => {
    const path = 'admin/policies/calls';
    const organization = randomUUID();
    const read = (query: string) => call(1, 'GET', `${path}?${query}`);
    /** Build one policy update body. */
    const update = (scope: object, expectedVersion: string, values: object) => ({
      scope,
      expectedVersion,
      values: { enabled: true, callMaxParticipants: 8, callMaxSeconds: 3600, ...values },
      reason: 'Synthetic test change',
    });

    const initial = (await read('scopeType=global')).body;
    expect(initial.values).toEqual({ enabled: true, callMaxParticipants: 8, callMaxSeconds: 3600 });
    expect((await call(2, 'GET', `${path}?scopeType=global`)).status).toBe(403);

    const regionBody = update({ type: 'region', id: 'IN' }, initial.version, { enabled: false });
    const key = randomUUID();
    const saved = await call(1, 'PUT', path, regionBody, key);
    expect(saved.status).toBe(200);
    expect((await call(1, 'PUT', path, regionBody, key)).body).toEqual(saved.body);
    expect((await call(1, 'PUT', path, { ...regionBody, reason: 'Different' }, key)).status).toBe(409);
    expect((await call(1, 'PUT', path, regionBody)).status).toBe(409);
    expect((await call(1, 'POST', `groups/${randomUUID()}/calls`, { mode: 'audio' })).body.code).toBe('CALLS_DISABLED');

    // Organization wins over region; an unset organization reads the global version.
    expect((await read('scopeType=organization&scopeId=' + organization)).body.version).toBe(initial.version);
    const restored = update({ type: 'region', id: 'IN' }, saved.body.version, { callMaxSeconds: 120 });
    const race = await Promise.all([call(1, 'PUT', path, restored), call(1, 'PUT', path, restored)]);
    expect(race.map(item => item.status).sort()).toEqual([200, 409]);

    const limited = await started();
    const seconds = (await db.query(
      'SELECT extract(epoch FROM expires_at-created_at)::int AS s FROM calls WHERE id=$1',
      [limited.id],
    )).rows[0].s;
    expect(seconds).toBe(120);

    const payloads = (await db.query('SELECT payload FROM call_event_outbox')).rows.map(row => row.payload);
    expect(payloads.filter(item => item.type === 'policy.changed')).toHaveLength(2);
    for (const payload of payloads) expect(() => validateEventEnvelope(payload)).not.toThrow();
    const history = await db.query(`SELECT 1 FROM call_scoped_history WHERE scope='region:IN'`);
    expect(history.rowCount).toBe(2);
  });
});
