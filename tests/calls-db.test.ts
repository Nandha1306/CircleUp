import { createHash, randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { SignJWT } from 'jose';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateEventEnvelope } from '../packages/events/contract.js';
import { migrateDomain } from '../packages/events/domain-migrate.js';
import { createService } from '../packages/server/index.js';
import { webhookReader, type LiveKit } from '../services/calls/src/livekit.js';
import type { Member, Membership } from '../services/calls/src/membership.js';
import { register } from '../services/calls/src/routes.js';
import { sweep } from '../services/calls/src/sweeper.js';
import { createCallApi } from '../packages/calls-ui/api.js';
import { CallError } from '../packages/calls-ui/model.js';
import { PendingDeclines } from '../apps/mobile/features/calls/pending-decline.js';

/** Build the synthetic user id that local mode gives to "Bearer local-N". */
const user = (n: number) => 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replaceAll('x', String(n));

describe.skipIf(!process.env.CALLS_TEST_URL)('Calls on PostgreSQL', () => {
  const schema = 'test_' + randomUUID().replaceAll('-', '');
  let db: pg.Pool;
  let app: FastifyInstance;

  // Fake LiveKit: room name to connected identities.
  const rooms = new Map<string, Set<string>>();
  const broken = { create: false, remove: false, delete: false, list: new Set<string>() };
  const keys = { apiKey: 'APItest', apiSecret: randomUUID() + randomUUID() };
  const fakeLiveKit: LiveKit = {
    readWebhook: webhookReader(keys),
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
  // Pairs as "blocker>blocked".
  const blocks = new Set<string>();
  const fakeMembership: Membership = {
    /** Decide membership from the flags above, or fail like an outage. */
    async check(_groupId, userId, other = ''): Promise<Member> {
      if (groupsDown) throw Object.assign(new Error('down'), { statusCode: 503 });

      return {
        active: userId !== user(9) && !removed.has(userId),
        role: userId === user(1) ? 2 : 1,
        groupFeaturesAvailable: true,
        region: 'IN',
        blocksOther: blocks.has(userId + '>' + other),
        blockedByOther: blocks.has(other + '>' + userId),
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

  /** Send a signed LiveKit message; the options break the signature on purpose. */
  async function webhook(event: object, options: { secret?: string; issuer?: string; hash?: string; ttl?: number } = {}) {
    const body = JSON.stringify({ createdAt: String(Math.floor(Date.now() / 1000) + 1), ...event });
    const token = await new SignJWT({ sha256: options.hash ?? createHash('sha256').update(body).digest('base64') })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(options.issuer ?? keys.apiKey)
      .setExpirationTime(Math.floor(Date.now() / 1000) + (options.ttl ?? 300))
      .sign(new TextEncoder().encode(options.secret ?? keys.apiSecret));

    return (await app.inject({
      method: 'POST',
      url: '/v1/calls/livekit/webhook',
      headers: { authorization: token, 'content-type': 'application/webhook+json' },
      payload: body,
    })).statusCode;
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

  /** Read who the "call ended" event names as having joined or refused. */
  const answered = async (id: string) => {
    const saved = await db.query(
      `SELECT payload FROM call_event_outbox WHERE payload->>'type'='call.ended' AND payload->'data'->>'callId'=$1`,
      [id],
    );
    validateEventEnvelope(saved.rows[0].payload);
    return (saved.rows[0].payload.data.answeredIds as string[]).sort();
  };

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

  it('reports availability without bypassing membership or hiding a disabled policy', async () => {
    const path = `groups/${randomUUID()}/calls/availability`;

    expect((await call(1, 'GET', path)).body).toEqual({ enabled: true });
    await db.query("UPDATE call_scoped_policy SET settings=jsonb_set(settings,'{enabled}','false') WHERE scope='global'");

    try {
      expect((await call(1, 'GET', path)).body).toEqual({ enabled: false });
      expect((await call(9, 'GET', path)).status).toBe(403);
      groupsDown = true;
      expect((await call(1, 'GET', path)).status).toBe(503);
    } finally {
      await db.query("UPDATE call_scoped_policy SET settings=jsonb_set(settings,'{enabled}','true') WHERE scope='global'");
    }
  });

  it('publishes optional caller, direct callee and the actual ringing deadline', async () => {
    const groupId = randomUUID();
    const made = await call(1, 'POST', `groups/${groupId}/calls`, { mode: 'audio', calleeId: user(2) });
    expect(made.status).toBe(201);
    const events = await db.query("SELECT payload FROM call_event_outbox WHERE payload->'data'->>'callId'=$1", [made.body.id]);
    const ringing = events.rows.find(row => row.payload.type === 'call.ringing').payload;
    expect(ringing.data).toMatchObject({ groupId, callId: made.body.id, callerId: user(1), calleeId: user(2) });
    expect(Date.parse(ringing.data.ringsUntil)).toBeLessThanOrEqual(Date.parse(ringing.occurredAt) + 60_000);
    validateEventEnvelope(ringing);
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
    // People who left before the end have still answered; the member who never joined has not.
    expect(await answered(id)).toEqual([user(2), user(3)].sort());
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

  it('accepts only messages signed by our LiveKit server', async () => {
    const { id } = await started();
    const event = { event: 'room_finished', room: { name: id } };

    expect(await webhook(event, { secret: 'x'.repeat(40) })).toBe(401);
    expect(await webhook(event, { issuer: 'APIother' })).toBe(401);
    expect(await webhook(event, { hash: 'changed' })).toBe(401);
    expect(await webhook(event, { ttl: -60 })).toBe(401);

    // A person's join token is signed with the same secret but proves nothing here.
    const joinToken = await new SignJWT({ video: { roomJoin: true, room: id } })
      .setProtectedHeader({ alg: 'HS256' }).setIssuer(keys.apiKey).setExpirationTime('1m')
      .sign(new TextEncoder().encode(keys.apiSecret));
    for (const [type, authorization] of [
      ['application/webhook+json', joinToken],
      ['application/webhook+json', 'Bearer local-1'],
      ['application/json', joinToken],
    ]) {
      const refused = await app.inject({
        method: 'POST', url: '/v1/calls/livekit/webhook',
        headers: { authorization, 'content-type': type }, payload: JSON.stringify(event),
      });
      expect([401, 415]).toContain(refused.statusCode);
    }
    expect((await state(id)).status).toBe('ringing');
  });

  it('applies LiveKit messages safely when they repeat or arrive late', async () => {
    const { id, path } = await started();
    await call(1, 'POST', path + '/join');
    await call(2, 'POST', path + '/join');
    rooms.set(id, new Set([user(1), user(2), user(3)]));
    const room = { name: id };
    /** Report who Calls still counts as present. */
    const present = async () => (await db.query(
      'SELECT user_id FROM call_participants WHERE call_id=$1 AND left_at IS NULL ORDER BY user_id', [id],
    )).rows.map(row => row.user_id);
    /** Move the clock back for one person. */
    const age = (n: number, seconds: number) => db.query(
      `UPDATE call_participants SET last_seen_at=last_seen_at-make_interval(secs=>$3),joined_at=joined_at-interval '1 minute'
       WHERE call_id=$1 AND user_id=$2`, [id, user(n), seconds]);

    // User 3 never joined through Calls; user 2 did.
    expect(await webhook({ event: 'participant_joined', room, participant: { identity: user(3) } })).toBe(204);
    expect(await webhook({ event: 'participant_joined', room, participant: { identity: user(2) } })).toBe(204);
    expect([...rooms.get(id)!]).toEqual([user(1), user(2)]);

    // Reconnecting: the same "left" message, but the person is back before the sweep.
    const leave = { event: 'participant_left', room, participant: { identity: user(2), disconnectReason: 'CLIENT_INITIATED' } };
    await age(2, 0);
    expect(await webhook(leave)).toBe(204);
    await sweep(db, fakeLiveKit, fakeMembership);
    expect(await present()).toEqual([user(1), user(2)]);

    // Really gone: marked left about 10 seconds later, not 30.
    rooms.get(id)!.delete(user(2));
    expect(await webhook(leave)).toBe(204);
    await sweep(db, fakeLiveKit, fakeMembership);
    expect(await present()).toEqual([user(1), user(2)]);
    await age(2, 11);
    await sweep(db, fakeLiveKit, fakeMembership);
    expect(await present()).toEqual([user(1)]);

    // An old message must not shorten the time of someone who has just joined again.
    await call(2, 'POST', path + '/join');
    expect(await webhook({ ...leave, createdAt: String(Math.floor(Date.now() / 1000) - 30) })).toBe(204);
    // A lost connection also keeps the full time.
    await db.query("UPDATE call_participants SET joined_at=now()-interval '1 minute' WHERE call_id=$1 AND user_id=$2", [id, user(1)]);
    rooms.get(id)!.delete(user(1));
    expect(await webhook({ ...leave, participant: { identity: user(1), disconnectReason: 'SIGNAL_CLOSE' } })).toBe(204);
    await db.query("UPDATE call_participants SET last_seen_at=last_seen_at-interval '11 seconds' WHERE call_id=$1", [id]);
    await sweep(db, fakeLiveKit, fakeMembership);
    expect(await present()).toEqual([user(1), user(2)]);

    // The room is gone, so the call is over, exactly once.
    const finish = { event: 'room_finished', room };
    expect(await Promise.all([webhook(finish), webhook(finish)])).toEqual([204, 204]);
    expect(await state(id)).toMatchObject({ status: 'ended', end_reason: 'empty', room_deleted: true });
    expect(await events(id, 'call.ended')).toBe(1);

    // Unknown rooms and other messages are ignored; a failed removal asks LiveKit to repeat it.
    expect(await webhook({ event: 'room_finished', room: { name: 'someone-elses-room' } })).toBe(204);
    expect(await webhook({ event: 'track_published', room, participant: { identity: user(1) } })).toBe(204);
    broken.remove = true;
    expect(await webhook({ event: 'participant_joined', room, participant: { identity: user(3) } })).toBe(503);
  });

  it('refuses one-to-one calls after a block in either direction, but not group calls', async () => {
    const base = `groups/${randomUUID()}/calls`;
    blocks.add(user(2) + '>' + user(3));

    try {
      for (const [from, to] of [[2, 3], [3, 2]]) {
        expect((await call(from, 'POST', base, { mode: 'audio', calleeId: user(to) })).body)
          .toMatchObject({ status: 409, code: 'CALL_UNAVAILABLE' });
      }
      expect((await call(3, 'POST', base, { mode: 'audio' })).status).toBe(201);
    } finally {
      blocks.clear();
    }
  });

  it('delivers a restored phone decline to the caller and recovers a lost response without duplicate events', async () => {
    const groupId = randomUUID();
    const created = await call(2, 'POST', `groups/${groupId}/calls`, { mode: 'audio', calleeId: user(3) });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    const send: typeof fetch = async (input, options) => {
      const response = await app.inject({
        method: options!.method as 'POST' | 'GET',
        url: new URL(String(input)).pathname,
        headers: Object.fromEntries(new Headers(options!.headers)),
      });
      return new Response(response.statusCode === 204 ? null : response.body, { status: response.statusCode });
    };
    const api = (member: number) => createCallApi({
      origin: 'https://synthetic-calls.example', groupId, fetch: send,
      session: { access: async () => `local-${member}` },
    });
    await expect(api(4).decline(id)).rejects.toMatchObject({ status: 404 });
    const incoming = await api(3).active();
    expect(incoming?.id).toBe(id);
    let attempts = 0;
    const pending = new PendingDeclines({
      current: () => true,
      quiet: () => {},
      send: async item => {
        await api(3).decline(item.call.id);
        if (++attempts === 1) throw new CallError(503, 'SYNTHETIC_LOST_RESPONSE');
      },
    });
    const target = { circle: { id: groupId, name: 'Synthetic', status: 'active' }, call: incoming! };
    try {
      pending.add(target);
      pending.add(target);
      await vi.waitFor(() => expect(attempts).toBe(2), { timeout: 5000 });
      expect(await api(2).active()).toBeUndefined();
      expect(await state(id)).toMatchObject({ status: 'ended', end_reason: 'declined' });
      expect(await events(id, 'call.ended')).toBe(1);
      expect((await db.query('SELECT user_id FROM call_declines WHERE call_id=$1', [id])).rows)
        .toEqual([{ user_id: user(3) }]);
    } finally { pending.close(); }
  });

  it('publishes one group decline update to the caller without declining another member', async () => {
    const groupId = randomUUID();
    const created = await call(2, 'POST', `groups/${groupId}/calls`, { mode: 'audio' });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    const incoming = (await call(3, 'GET', `groups/${groupId}/calls/active`)).body;
    const pending = new PendingDeclines({
      current: () => true,
      quiet: () => {},
      send: async item => {
        expect((await call(3, 'POST', `groups/${groupId}/calls/${item.call.id}/decline`)).status).toBe(204);
      },
    });
    const target = { circle: { id: groupId, name: 'Synthetic', status: 'active' }, call: incoming };
    try {
      pending.add(target);
      pending.add(target);
      await vi.waitFor(async () => expect(await events(id, 'call.changed')).toBe(1));
      expect((await call(2, 'GET', `groups/${groupId}/calls/active`)).body).toMatchObject({ id, declinedCount: 1 });
      expect((await call(3, 'GET', `groups/${groupId}/calls/active`)).body.response).toBe('declined');
      expect((await call(4, 'GET', `groups/${groupId}/calls/active`)).body.response).toBe('none');
      expect(await events(id, 'call.ended')).toBe(0);
    } finally { pending.close(); }
  });

  it('keeps one-to-one calls private, limited to two and separate from group calls', async () => {
    const groupId = randomUUID();
    const base = `groups/${groupId}/calls`;

    expect((await call(2, 'POST', base, { mode: 'audio', calleeId: user(2).toUpperCase() })).body)
      .toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    expect((await call(2, 'POST', base, { mode: 'audio', calleeId: 'not-a-uuid' })).body)
      .toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    expect((await call(2, 'POST', base, { mode: 'audio', calleeId: user(3), extra: true })).body)
      .toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    expect((await call(2, 'POST', base, { mode: 'audio', calleeId: user(9) })).body)
      .toMatchObject({ status: 404, code: 'UNKNOWN_MEMBER' });

    const key = randomUUID();
    const startedDirect = await call(2, 'POST', base, { mode: 'audio', calleeId: user(3) }, key);
    expect(startedDirect.status).toBe(201);
    const id = startedDirect.body.id as string;
    const path = `${base}/${id}`;

    expect(startedDirect.body).toMatchObject({
      mode: 'audio',
      status: 'ringing',
      startedBy: user(2),
      calleeId: user(3),
    });

    const row = (await db.query('SELECT callee_id,max_participants FROM calls WHERE id=$1', [id])).rows[0];
    expect(row).toEqual({ callee_id: user(3), max_participants: 2 });

    // Same retry key replays the call; a different callee conflicts.
    const replay = await call(2, 'POST', base, { mode: 'audio', calleeId: user(3) }, key);
    expect(replay.status).toBe(201);
    expect(replay.body.id).toBe(id);
    expect((await call(2, 'POST', base, { mode: 'audio', calleeId: user(4) }, key)).body)
      .toMatchObject({ status: 409, code: 'IDEMPOTENCY_CONFLICT' });

    // A third member and the circle owner (user 1) cannot see or touch the call.
    for (const outsider of [4, 1]) {
      expect((await call(outsider, 'GET', base + '/active')).body)
        .toMatchObject({ status: 404, code: 'NO_ACTIVE_CALL' });
      expect((await call(outsider, 'POST', path + '/join')).body)
        .toMatchObject({ status: 404, code: 'UNKNOWN_CALL' });
      expect((await call(outsider, 'POST', path + '/decline')).body)
        .toMatchObject({ status: 404, code: 'UNKNOWN_CALL' });
      expect((await call(outsider, 'DELETE', path + '/participation')).body)
        .toMatchObject({ status: 404, code: 'UNKNOWN_CALL' });
      expect((await call(outsider, 'DELETE', path)).body)
        .toMatchObject({ status: 404, code: 'UNKNOWN_CALL' });
      expect((await call(outsider, 'POST', base, { mode: 'video' })).body)
        .toMatchObject({ status: 409, code: 'CIRCLE_BUSY' });
    }

    expect((await call(2, 'POST', path + '/join')).status).toBe(200);
    expect((await call(3, 'POST', path + '/join')).status).toBe(200);
    expect((await state(id)).status).toBe('active');

    // Leaving ends a one-to-one call for both people.
    expect((await call(3, 'DELETE', path + '/participation')).status).toBe(204);
    expect(await state(id)).toMatchObject({ status: 'ended', end_reason: 'ended_by_user', room_deleted: true });
    expect((await call(2, 'GET', base + '/active')).status).toBe(404);

    // Declining a one-to-one call saves the decline and ends it with only call.ended.
    const second = await call(2, 'POST', base, { mode: 'video', calleeId: user(3) });
    expect(second.status).toBe(201);
    const secondId = second.body.id as string;
    const secondPath = `${base}/${secondId}`;

    expect((await call(3, 'POST', secondPath + '/decline')).status).toBe(204);
    expect(await state(secondId)).toMatchObject({ status: 'ended', end_reason: 'declined', room_deleted: true });
    expect((await db.query('SELECT user_id FROM call_declines WHERE call_id=$1', [secondId])).rows)
      .toEqual([{ user_id: user(3) }]);
    expect(await events(secondId, 'call.ended')).toBe(1);
    // Refusing is an answer, so this person is not told about a missed call.
    expect(await answered(secondId)).toContain(user(3));
    expect(await events(secondId, 'call.changed')).toBe(0);

    // A group call still works for every member once the one-to-one call ends.
    const groupCall = await call(4, 'POST', base, { mode: 'audio' });
    expect(groupCall.status).toBe(201);
    expect(groupCall.body.calleeId).toBeUndefined();
    expect((await call(1, 'GET', base + '/active')).status).toBe(200);
    expect((await call(2, 'POST', `${base}/${groupCall.body.id}/join`)).status).toBe(200);
    expect((await call(3, 'POST', `${base}/${groupCall.body.id}/join`)).status).toBe(200);
    expect((await call(4, 'POST', `${base}/${groupCall.body.id}/join`)).status).toBe(200);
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

    // Switching calls off also stops the call that is already running.
    const current = (await read('scopeType=region&scopeId=IN')).body;
    const off = update({ type: 'region', id: 'IN' }, current.version, { enabled: false });
    expect((await call(1, 'PUT', path, off)).status).toBe(200);
    expect((await call(1, 'POST', limited.path + '/join')).body.code).toBe('CALLS_DISABLED');

    await sweep(db, fakeLiveKit, fakeMembership);
    expect(await state(limited.id)).toMatchObject({ status: 'ended', end_reason: 'disabled' });
  });
});
