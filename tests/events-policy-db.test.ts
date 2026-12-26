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
});
