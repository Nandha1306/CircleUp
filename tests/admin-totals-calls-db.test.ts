import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrateDomain } from '../packages/events/domain-migrate.js';
import type { AdminActor } from '../packages/member-auth/admin.js';
import { totalsScope } from '../packages/member-auth/totals.js';
import { createService } from '../packages/server/index.js';
import { callTotals, callTotalsRoute } from '../services/calls/src/totals.js';

const url = process.env.CALLS_TEST_URL;

/** Read the Calls scope of a synthetic admin. */
const scopeOf = (...grants: AdminActor['grants']) =>
  totalsScope({ userId: randomUUID(), sessionId: randomUUID(), expiresAt: 0, grants }, 'calls');

it('opens Calls totals only for a global or regional calls grant', () => {
  expect(scopeOf({ domain: 'calls', type: 'global' })).toEqual({ global: true, regions: [] });
  expect(scopeOf({ domain: 'calls', type: 'region', id: 'IN' })).toEqual({
    global: false,
    regions: ['IN'],
  });
  expect(scopeOf({ domain: 'calls', type: 'organization', id: randomUUID() })).toBeUndefined();
  expect(scopeOf({ domain: 'reports', type: 'global' })).toBeUndefined();
  expect(totalsScope(undefined, 'calls')).toBeUndefined();
});

describe.skipIf(!url)('Calls totals on PostgreSQL', () => {
  const schema = 'totals_' + randomUUID().replaceAll('-', '');
  let db: pg.Pool;
  let app: FastifyInstance;

  // The start of the current UTC day, moved by an interval.
  const utcDay = (shift: string) =>
    `(date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') + interval '${shift}'`;

  /** Save one call; each gets its own group because a group has one live call. */
  const addCall = (region: string, status: string, createdAt: string, expiresAt = `now()+interval '1 hour'`) =>
    db.query(
      `INSERT INTO calls(id,group_id,region,mode,status,started_by,max_participants,created_at,expires_at)
       VALUES($1,$2,$3,'audio',$4,$5,8,${createdAt},${expiresAt})`,
      [randomUUID(), randomUUID(), region, status, randomUUID()],
    );

  beforeAll(async () => {
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('MEMBER_JWT_PUBLIC_KEY_FILE', '');
    // A database clock outside UTC proves that "today" does not follow the server's zone.
    db = new pg.Pool({
      connectionString: url,
      options: `-c search_path=${schema} -c timezone=Asia/Kolkata`,
    });
    await db.query('CREATE SCHEMA ' + schema);
    vi.stubEnv('CALLS_DATABASE_NAME', (await db.query('SELECT current_database() AS n')).rows[0].n);
    await migrateDomain(db, 'calls');

    for (let i = 0; i < 5; i++) await addCall('IN', 'ended', utcDay('0 seconds'));
    await addCall('IN', 'active', utcDay('0 seconds'));
    await addCall('IN', 'ringing', utcDay('0 seconds'));
    await addCall('IN', 'active', utcDay('-1 microsecond'));
    await addCall('IN', 'active', utcDay('-1 day'), `now()-interval '1 minute'`);
    await addCall('US', 'active', utcDay('0 seconds'));

    app = createService('calls', instance => callTotalsRoute(instance, db));
  }, 30000);

  afterAll(async () => {
    await app?.close();
    await db?.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await db?.end();
    vi.unstubAllEnvs();
  });

  it('counts the UTC day and unexpired active calls', async () => {
    expect(await callTotals(db, { global: true, regions: [] })).toEqual({
      scope: 'global',
      totals: { startedToday: { count: 8 }, activeNow: { count: 3 } },
    });
  });

  it('limits a regional admin and hides small numbers', async () => {
    expect(await callTotals(db, { global: false, regions: ['IN'] })).toEqual({
      scope: 'regions',
      totals: { startedToday: { count: 7 }, activeNow: { fewerThan: 5 } },
    });
    expect(await callTotals(db, { global: false, regions: ['ZZ'] })).toEqual({
      scope: 'regions',
      totals: { startedToday: { fewerThan: 5 }, activeNow: { fewerThan: 5 } },
    });
  });

  it('answers only the administrator and is never stored', async () => {
    const ask = (token: string) =>
      app.inject({ url: '/v1/admin/totals/calls', headers: { authorization: 'Bearer ' + token } });

    const allowed = await ask('local-1');
    expect(allowed.statusCode).toBe(200);
    expect(allowed.headers['cache-control']).toBe('no-store');

    const refused = await ask('local-2');
    expect(refused.statusCode).toBe(403);
    expect(refused.headers['cache-control']).toBe('no-store');
    expect(refused.body).not.toContain('startedToday');
  });
});
