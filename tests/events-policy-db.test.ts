import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AdminActor } from '../packages/member-auth/admin.js';

const who = vi.hoisted(() => ({ admin: undefined as AdminActor | undefined, member: undefined as string | undefined }));

// Tokens are checked elsewhere; here the caller is chosen by the test, with the real permission check.
vi.mock('../packages/member-auth/requests.js', async () => {
  const { permits } = await import('../packages/member-auth/admin.js');
  const { MemberError } = await import('../packages/member-auth/server.js');

  return {
    installMembers: () => {},
    memberMode: () => false,
    memberFor: () => (who.member ? { userId: who.member } : undefined),
    requirePolicyAdmin: (_request: unknown, domain: string, scope: { type: 'global' }) => {
      if (!who.admin || !permits(who.admin, domain, scope)) throw new MemberError(403, 'ADMIN_SCOPE_DENIED');

      return who.admin;
    },
  };
});

import { register } from '../services/events/src/routes.js';

const url = process.env.EVENTS_TEST_URL;

describe.skipIf(!url)('events settings on PostgreSQL', () => {
  const schema = 'events_policy_' + randomUUID().replaceAll('-', '');
  const path = '/v1/admin/policies/events';
  const actor = (grants: AdminActor['grants']): AdminActor =>
    ({ userId: randomUUID(), sessionId: randomUUID(), expiresAt: Date.now() + 60_000, grants }) as AdminActor;
  let db: pg.Pool;
  let app: FastifyInstance;

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url, options: '-c search_path=' + schema });
    await db.query('CREATE SCHEMA ' + schema);
    const folder = 'services/events/migrations/';
    for (const file of readdirSync(folder).filter(name => name.endsWith('.sql')).sort()) {
      await db.query(readFileSync(folder + file, 'utf8'));
    }
    app = Fastify();
    register(app, db, {
      ready: async () => {},
      membership: async () => ({ active: true, groupFeaturesAvailable: true, role: 'member', region: 'IN' }),
    } as never);
    who.admin = actor([{ domain: 'events', type: 'global' }]);
    who.member = randomUUID();
  });

  afterAll(async () => {
    await app.close();
    await db.query('DROP SCHEMA ' + schema + ' CASCADE');
    await db.end();
  });

  /** Read one scope. */
  const read = async (query = 'scopeType=global') => (await app.inject(path + '?' + query)).json();

  /** Try to save the switch. */
  const save = async (version: string, enabled: boolean, scope: object = { type: 'global' }, key: string = randomUUID()) => {
    const response = await app.inject({
      method: 'PUT', url: path, headers: { 'idempotency-key': key },
      payload: { scope, expectedVersion: version, values: { enabled }, reason: 'Maintenance' },
    });

    return { status: response.statusCode, body: response.json() };
  };

  /** Create an event as the member. */
  const create = async (key: string = randomUUID()) => (await app.inject({
    method: 'POST', url: `/v1/groups/11111111-1111-4111-8111-111111111111/events`, headers: { 'idempotency-key': key },
    payload: { title: 'Picnic', startsAt: '2027-01-16T12:00:00Z', timeZone: 'Asia/Kolkata', place: 'Park' },
  }));

  it('turns new events off and on, but still confirms one that was already created', async () => {
    expect(await read()).toEqual({ scope: { type: 'global' }, version: 'v1', values: { enabled: true } });
    const before = randomUUID();
    expect((await create(before)).statusCode).toBe(201);

    const key = randomUUID();
    const off = await save('v1', false, undefined, key);
    expect(off).toMatchObject({ status: 200, body: { version: 'v2', values: { enabled: false } } });
    expect((await save('v1', false, undefined, key)).body).toEqual(off.body);
    expect((await save('v1', true, undefined, key)).status).toBe(409);
    expect((await save('v1', true)).body.code).toBe('VERSION_CONFLICT');

    expect((await create()).json().code).toBe('FEATURE_DISABLED');
    expect((await create(before)).statusCode).toBe(201);
    expect((await app.inject('/v1/groups/11111111-1111-4111-8111-111111111111/events')).statusCode).toBe(200);
    expect((await save('v2', true)).status).toBe(200);
    expect((await create()).statusCode).toBe(201);
  });

  it('lets a region differ from the rest, and records every change', async () => {
    const india = { type: 'region', id: 'IN' };
    expect((await read('scopeType=region&scopeId=IN')).version).toBe('v3');
    expect((await save('v3', false, india)).body).toMatchObject({ scope: india, version: 'v4' });
    expect((await create()).json().code).toBe('FEATURE_DISABLED');
    expect((await read()).values.enabled).toBe(true);
    expect((await save('v4', true, india)).status).toBe(200);
    expect((await db.query('SELECT scope,before_enabled,after_enabled FROM events_policy_audit ORDER BY revision')).rows)
      .toEqual([
        { scope: 'global', before_enabled: true, after_enabled: false },
        { scope: 'global', before_enabled: false, after_enabled: true },
        { scope: 'region:IN', before_enabled: true, after_enabled: false },
        { scope: 'region:IN', before_enabled: false, after_enabled: true },
      ]);
  });

  it('saves only one of two simultaneous changes and refuses other admins', async () => {
    const { version } = await read();
    const both = await Promise.all([save(version, false), save(version, false)]);
    expect(both.map(result => result.status).sort()).toEqual([200, 409]);

    for (const query of ['', 'scopeType=region&scopeId=in', 'scopeType=global&x=1']) {
      expect((await app.inject(path + '?' + query)).statusCode).toBe(400);
    }
    const global = who.admin;
    who.admin = actor([{ domain: 'expenses', type: 'global' }]);
    expect((await app.inject(path + '?scopeType=global')).statusCode).toBe(403);
    expect((await save('v9', true)).status).toBe(403);
    who.admin = actor([{ domain: 'events', type: 'region', id: 'IN' }]);
    expect((await app.inject(path + '?scopeType=global')).statusCode).toBe(403);
    expect((await app.inject(path + '?scopeType=region&scopeId=IN')).statusCode).toBe(200);
    who.admin = global;
  });

  /** Read one page of a scope's history. */
  const history = async (query: string) => {
    const response = await app.inject(path + '/history?' + query);

    return { status: response.statusCode, body: response.json() };
  };

  /** Try to restore an earlier version. */
  const restore = async (
    scope: object,
    version: string,
    expectedVersion: string,
    key: string = randomUUID(),
    headers = {},
  ) => {
    const response = await app.inject({
      method: 'POST', url: path + '/rollback', headers: { 'idempotency-key': key, ...headers },
      payload: { scope, version, expectedVersion, reason: 'Undo a mistake' },
    });

    return { status: response.statusCode, body: response.json() };
  };

  it('lists the recorded changes of one scope, newest first', async () => {
    const scope = { type: 'region', id: 'NP' };
    const { version: inherited } = await read('scopeType=region&scopeId=NP');
    expect((await history('scopeType=region&scopeId=NP')).body).toEqual({ items: [] });

    const first = (await save(inherited, false, scope)).body;
    // A global change in between must not appear here or become the "before" version.
    await save((await read()).version, true);
    const second = (await save(first.version, true, scope)).body;

    const { body } = await history('scopeType=region&scopeId=NP');
    expect(body).toEqual({
      items: [
        {
          id: expect.any(String), version: Number(second.version.slice(1)), actorId: who.admin!.userId,
          reason: 'Maintenance', before: first, after: second, createdAt: expect.any(String),
        },
        {
          id: expect.any(String), version: Number(first.version.slice(1)), actorId: who.admin!.userId,
          reason: 'Maintenance', before: { scope, version: inherited, values: { enabled: false } },
          after: first, createdAt: expect.any(String),
        },
      ],
    });
    expect((await history('scopeType=global')).body.items.at(-1).before)
      .toEqual({ scope: { type: 'global' }, version: 'v1', values: { enabled: true } });
  });

  it('pages through more than 100 changes without gaps or repeats', async () => {
    await db.query(
      `INSERT INTO events_policy_audit(scope,revision,actor_id,reason,before_enabled,after_enabled)
       SELECT 'region:ZZ',10000+n,$1,'Synthetic change',true,false FROM generate_series(1,101) n`,
      [randomUUID()],
    );

    const first = (await history('scopeType=region&scopeId=ZZ')).body;
    expect(first.items).toHaveLength(100);
    expect(first.nextCursor).toBe('10002');
    const last = (await history('scopeType=region&scopeId=ZZ&before=' + first.nextCursor)).body;
    expect(last.items.map((item: { version: number }) => item.version)).toEqual([10001]);
    expect(last.nextCursor).toBeUndefined();

    for (const query of ['', 'scopeType=global&before=0', 'scopeType=global&before=x', 'scopeType=global&x=1']) {
      expect((await history(query)).status, query).toBe(400);
    }
  });

  it('restores an old value as a new version, once per retry key', async () => {
    const scope = { type: 'region', id: 'LK' };
    const { version: inherited } = await read('scopeType=region&scopeId=LK');
    const off = (await save(inherited, false, scope)).body;
    const on = (await save(off.version, true, scope)).body;
    const old = (await history('scopeType=region&scopeId=LK')).body.items;

    const key = randomUUID();
    const restored = await restore(scope, off.version, on.version, key);
    expect(restored).toMatchObject({ status: 200, body: { scope, values: { enabled: false } } });
    expect(Number(restored.body.version.slice(1))).toBeGreaterThan(Number(on.version.slice(1)));
    expect(await read('scopeType=region&scopeId=LK')).toEqual(restored.body);

    // A retry repeats the answer, and the key cannot be used for another restore or a save.
    expect((await restore(scope, off.version, on.version, key)).body).toEqual(restored.body);
    expect((await restore(scope, on.version, on.version, key)).body.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await save(on.version, false, scope, key)).body.code).toBe('IDEMPOTENCY_CONFLICT');

    const items = (await history('scopeType=region&scopeId=LK')).body.items;
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ reason: 'Undo a mistake', before: on, after: restored.body });
    expect(items.slice(1)).toEqual(old);
  });

  it('refuses a stale or unknown restore and changes nothing', async () => {
    const scope = { type: 'region', id: 'BT' };
    const { version: inherited } = await read('scopeType=region&scopeId=BT');
    const off = (await save(inherited, false, scope)).body;
    const on = (await save(off.version, true, scope)).body;

    expect((await restore(scope, off.version, off.version)).status).toBe(409);
    expect((await restore(scope, off.version, off.version, undefined, { 'if-match': `"${off.version}"` })).status).toBe(412);
    expect((await restore(scope, off.version, on.version, undefined, { 'if-match': '"v1"' })).status).toBe(412);
    // Another scope's version is as unknown as one that never existed.
    expect((await restore(scope, 'v2', on.version)).status).toBe(404);
    expect((await restore(scope, 'v999999', on.version)).body.code).toBe('POLICY_VERSION_NOT_FOUND');
    expect((await restore(scope, '2', on.version)).status).toBe(400);
    expect((await restore(scope, off.version, on.version, 'short')).status).toBe(400);
    expect(await read('scopeType=region&scopeId=BT')).toEqual(on);

    const both = await Promise.all([
      restore(scope, off.version, on.version),
      restore(scope, off.version, on.version),
    ]);
    expect(both.map(result => result.status).sort()).toEqual([200, 409]);
  });

  it('keeps history and restore inside the admin scope, even for a finished retry', async () => {
    const global = who.admin!;
    const scope = { type: 'region', id: 'MV' };
    const off = (await save((await read('scopeType=region&scopeId=MV')).version, false, scope)).body;
    const on = (await save(off.version, true, scope)).body;
    const key = randomUUID();
    expect((await restore(scope, off.version, on.version, key)).status).toBe(200);

    // The same person, but now limited to India.
    who.admin = { ...global, grants: [{ domain: 'events', type: 'region', id: 'IN' }] };
    const organization = 'scopeType=organization&scopeId=' + randomUUID();
    for (const query of ['scopeType=global', 'scopeType=region&scopeId=MV', organization]) {
      expect((await history(query)).status, query).toBe(403);
    }
    expect((await history('scopeType=region&scopeId=IN')).body.items).toHaveLength(2);
    expect((await restore(scope, off.version, on.version, key)).status).toBe(403);
    expect((await restore({ type: 'global' }, 'v2', 'v3')).status).toBe(403);

    who.admin = actor([{ domain: 'expenses', type: 'global' }]);
    expect((await history('scopeType=global')).status).toBe(403);
    who.admin = global;
  });
});
