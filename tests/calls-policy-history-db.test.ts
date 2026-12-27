import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { validateEventEnvelope } from '../packages/events/contract.js';
import { migrateDomain } from '../packages/events/domain-migrate.js';
import type { AdminActor } from '../packages/member-auth/admin.js';

const who = vi.hoisted(() => ({ admin: undefined as AdminActor | undefined }));

// Tokens are checked elsewhere; here the caller is chosen by the test, with the real permission check.
vi.mock('../packages/member-auth/requests.js', async () => {
  const { permits } = await import('../packages/member-auth/admin.js');
  const { MemberError } = await import('../packages/member-auth/server.js');

  return {
    memberMode: () => true,
    requirePolicyAdmin: (_request: unknown, domain: string, scope: { type: 'global' }) => {
      if (!who.admin || !permits(who.admin, domain, scope)) throw new MemberError(403, 'ADMIN_SCOPE_DENIED');

      return who.admin;
    },
  };
});

import { callPolicyRoutes } from '../services/calls/src/policies.js';

const url = process.env.CALLS_TEST_URL;

describe.skipIf(!url)('Calls policy history on PostgreSQL', () => {
  const schema = 'calls_policy_' + randomUUID().replaceAll('-', '');
  const path = '/v1/admin/policies/calls';
  const actor = (grants: AdminActor['grants']): AdminActor => ({
    userId: randomUUID(),
    sessionId: randomUUID(),
    expiresAt: Date.now() + 60_000,
    grants,
  });
  const defaults = { enabled: true, callMaxParticipants: 8, callMaxSeconds: 3600 };
  let db: pg.Pool;
  let app: FastifyInstance;

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url, options: '-c search_path=' + schema });
    await db.query('CREATE SCHEMA ' + schema);
    vi.stubEnv('CALLS_DATABASE_NAME', (await db.query('SELECT current_database() AS n')).rows[0].n);
    await migrateDomain(db, 'calls');
    app = Fastify();
    callPolicyRoutes(app, db);
    who.admin = actor([{ domain: 'calls', type: 'global' }]);
  }, 30000);

  afterAll(async () => {
    await app?.close();
    await db?.query('DROP SCHEMA ' + schema + ' CASCADE');
    await db?.end();
    vi.unstubAllEnvs();
  });

  /** Send one admin request and return its status and body. */
  async function send(method: 'GET' | 'PUT' | 'POST', address: string, payload?: object, headers = {}) {
    const response = await app.inject({
      method,
      url: path + address,
      headers: { 'idempotency-key': randomUUID(), ...headers },
      payload,
    });

    return { status: response.statusCode, body: response.json() };
  }

  /** Save values for a region, on top of the defaults. */
  const save = (id: string, expectedVersion: string, values: object, headers = {}) =>
    send('PUT', '', {
      scope: { type: 'region', id },
      expectedVersion,
      values: { ...defaults, ...values },
      reason: 'Synthetic change',
    }, headers);

  /** Restore one of a region's earlier versions. */
  const restore = (id: string, version: string, expectedVersion: string, headers = {}) =>
    send('POST', '/rollback', {
      scope: { type: 'region', id },
      version,
      expectedVersion,
      reason: 'Undo a mistake',
    }, headers);

  const history = (id: string, more = '') => send('GET', `/history?scopeType=region&scopeId=${id}${more}`);

  /** Give a region two versions: 4 people, then 6 people. */
  async function twoVersions(id: string) {
    const { version } = (await send('GET', '?scopeType=region&scopeId=' + id)).body;
    const four = (await save(id, version, { callMaxParticipants: 4 })).body;
    const six = (await save(id, four.version, { callMaxParticipants: 6 })).body;

    return { inherited: version as string, four, six };
  }

  it('lists the recorded changes of one scope, newest first', async () => {
    expect((await history('IN')).body).toEqual({ items: [] });
    const { inherited, four, six } = await twoVersions('IN');
    await twoVersions('US');

    expect((await history('IN')).body).toEqual({
      items: [
        {
          id: expect.any(String),
          version: Number(six.version.slice(1)),
          actorId: who.admin!.userId,
          reason: 'Synthetic change',
          before: four,
          after: six,
          createdAt: expect.any(String),
        },
        {
          id: expect.any(String),
          version: Number(four.version.slice(1)),
          actorId: who.admin!.userId,
          reason: 'Synthetic change',
          before: { scope: { type: 'region', id: 'IN' }, version: inherited, values: defaults },
          after: four,
          createdAt: expect.any(String),
        },
      ],
    });
  });

  it('pages through more than 100 changes without gaps or repeats', async () => {
    const view = { scope: { type: 'region', id: 'ZZ' }, version: 'v1', values: defaults };
    await db.query(
      `INSERT INTO call_scoped_history(scope,revision,actor_id,reason,before_values,after_values)
       SELECT 'region:ZZ',10000+n,$1,'Synthetic change',$2,$2 FROM generate_series(1,101) n`,
      [randomUUID(), view],
    );

    const first = (await history('ZZ')).body;
    expect(first.items).toHaveLength(100);
    expect(first.nextCursor).toBe('10002');
    const last = (await history('ZZ', '&before=' + first.nextCursor)).body;
    expect(last.items.map((item: { version: number }) => item.version)).toEqual([10001]);
    expect(last.nextCursor).toBeUndefined();

    for (const more of ['&before=0', '&before=x', '&other=1']) {
      expect((await history('ZZ', more)).status, more).toBe(400);
    }
  });

  it('restores old values as a new version, once per retry key', async () => {
    const { four, six } = await twoVersions('LK');
    const old = (await history('LK')).body.items;
    const key = { 'idempotency-key': randomUUID() };

    const restored = await restore('LK', four.version, six.version, key);
    expect(restored).toMatchObject({ status: 200, body: { values: four.values } });
    expect(Number(restored.body.version.slice(1))).toBeGreaterThan(Number(six.version.slice(1)));
    expect((await send('GET', '?scopeType=region&scopeId=LK')).body).toEqual(restored.body);

    // A retry repeats the answer, and the key cannot be used for another restore or a save.
    expect((await restore('LK', four.version, six.version, key)).body).toEqual(restored.body);
    expect((await restore('LK', six.version, six.version, key)).status).toBe(409);
    expect((await save('LK', six.version, {}, key)).status).toBe(409);

    const items = (await history('LK')).body.items;
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ reason: 'Undo a mistake', before: six, after: restored.body });
    expect(items.slice(1)).toEqual(old);

    const { rows } = await db.query(
      `SELECT payload FROM call_event_outbox WHERE payload->'data'->'scope'->>'id'='LK'`,
    );
    expect(rows).toHaveLength(3);
    for (const { payload } of rows) expect(() => validateEventEnvelope(payload)).not.toThrow();
  });

  it('refuses stale, unknown and no longer allowed versions and changes nothing', async () => {
    const { four, six } = await twoVersions('BT');
    expect((await restore('BT', four.version, four.version)).status).toBe(409);
    expect((await restore('BT', four.version, four.version, { 'if-match': `"${four.version}"` })).status).toBe(412);
    expect((await restore('BT', 'v999999', six.version)).status).toBe(404);
    expect((await restore('BT', '2', six.version)).status).toBe(400);
    // India's version is as unknown here as one that never existed.
    const india = (await history('IN')).body.items[0].version;
    expect((await restore('BT', 'v' + india, six.version)).status).toBe(404);

    // Stand-in for a limit that was allowed when it was saved and is too high today.
    await db.query(
      `UPDATE call_scoped_history
       SET after_values=jsonb_set(after_values,'{values,callMaxParticipants}','101')
       WHERE scope='region:BT' AND revision=$1`,
      [four.version.slice(1)],
    );
    expect((await restore('BT', four.version, six.version)).status).toBe(400);
    expect((await send('GET', '?scopeType=region&scopeId=BT')).body).toEqual(six);

    const both = await Promise.all([
      restore('BT', six.version, six.version),
      restore('BT', six.version, six.version),
    ]);
    expect(both.map(result => result.status).sort()).toEqual([200, 409]);
  });

  it('keeps history and restore inside the admin scope, even for a finished retry', async () => {
    const global = who.admin!;
    const { four, six } = await twoVersions('MV');
    const key = { 'idempotency-key': randomUUID() };
    expect((await restore('MV', four.version, six.version, key)).status).toBe(200);

    // The same person, but now limited to India.
    who.admin = { ...global, grants: [{ domain: 'calls', type: 'region', id: 'IN' }] };
    expect((await history('IN')).status).toBe(200);
    expect((await history('MV')).status).toBe(403);
    expect((await send('GET', '/history?scopeType=global')).status).toBe(403);
    expect((await send('GET', '/history?scopeType=organization&scopeId=' + randomUUID())).status).toBe(403);
    expect((await restore('MV', four.version, six.version, key)).status).toBe(403);

    const everywhere = { scope: { type: 'global' }, version: 'v1', expectedVersion: 'v1', reason: 'Undo' };
    expect((await send('POST', '/rollback', everywhere)).status).toBe(403);

    who.admin = actor([{ domain: 'expenses', type: 'global' }]);
    expect((await history('IN')).status).toBe(403);
    who.admin = global;
  });
});
