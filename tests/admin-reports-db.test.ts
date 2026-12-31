import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { validGrant } from '../packages/member-auth/admin.js';
import { MemberError } from '../packages/member-auth/server.js';
import { createService } from '../packages/server/index.js';
import { createReport } from '../services/admin/src/reports.js';
import { register } from '../services/admin/src/routes.js';

const url = process.env.ADMIN_TEST_URL;
const [ana, ben, admin] = [randomUUID(), randomUUID(), randomUUID()];

it('gives the shared permissions only to global admins', () => {
  for (const domain of ['reports', 'places', 'organizations']) {
    expect(validGrant({ domain, type: 'global' })).toBe(true);
    expect(validGrant({ domain, type: 'region', id: 'IN' })).toBe(false);
  }
});

describe.skipIf(!url)('reports on PostgreSQL', () => {
  const schema = 'admin_' + randomUUID().replaceAll('-', '');
  let db: pg.Pool;
  let app: FastifyInstance;

  beforeAll(async () => {
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    db = new pg.Pool({ connectionString: url, options: '-c search_path=' + schema });
    await db.query('CREATE SCHEMA ' + schema);
    for (const file of readdirSync('services/admin/migrations').sort()) {
      await db.query(readFileSync('services/admin/migrations/' + file, 'utf8'));
    }
    app = createService('admin', instance =>
      register(instance, {
        pool: db,
        member: request => request.headers['x-member'] as string | undefined,
        admin: (request, permission) => {
          if (!['yes', permission].includes(String(request.headers['x-admin']))) throw new MemberError(403, 'ADMIN_SCOPE_DENIED');

          return admin;
        },
      }),
    );
  });

  afterAll(async () => {
    await app.close();
    await db.query('DROP SCHEMA ' + schema + ' CASCADE');
    await db.end();
    vi.unstubAllEnvs();
  });

  /** Send one request as a member or as the admin. */
  async function call(who: string, method: 'GET' | 'POST' | 'PUT', path: string, payload?: object, key = randomUUID() as string) {
    const response = await app.inject({
      method,
      url: '/v1' + path,
      payload,
      headers: { 'idempotency-key': key, ...(who === 'admin' ? { 'x-admin': 'yes' } : who.startsWith('only:') ? { 'x-admin': who.slice(5) } : who ? { 'x-member': who } : {}) },
    });

    return { status: response.statusCode, body: response.json(), cache: response.headers['cache-control'] };
  }

  const about = (targetId: string, reason = 'Rude messages') => ({ targetType: 'user', targetId, reason });

  it('saves a report once, hides the reporter and refuses misuse', async () => {
    const key = randomUUID();
    const first = await call(ana, 'POST', '/reports', about(ben), key);
    expect(first).toMatchObject({ status: 201, cache: 'no-store', body: { status: 'open', target: about(ben) } });
    expect(JSON.stringify(first.body)).not.toContain(ana);
    expect((await call(ana, 'POST', '/reports', about(ben), key)).body.id).toBe(first.body.id);
    expect((await call(ana, 'POST', '/reports', about(ben, 'Other text'), key)).body.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await call(ana, 'POST', '/reports', about(ben, 'Again'))).body.code).toBe('ALREADY_REPORTED');
    expect((await call(ana, 'POST', '/reports', about(ana))).body.code).toBe('CANNOT_REPORT_YOURSELF');
    expect((await call('', 'POST', '/reports', about(ben))).status).toBe(401);

    for (const body of [about('not-an-id'), about(ben, '   '), about(ben, 'x'.repeat(1001)),
      { ...about(ben), extra: 1 }, { ...about(ben), targetType: 'event' }]) {
      expect((await call(ben, 'POST', '/reports', body)).status).toBe(400);
    }
    expect((await call(ben, 'POST', '/reports', about(ana), 'short')).status).toBe(400);
  });

  it('refuses a report about something Groups does not know', async () => {
    const body = { targetType: 'group', targetId: randomUUID(), reason: 'Synthetic reason' };
    const save = (exists: boolean) =>
      createReport(db, randomUUID(), 'retry-key-' + randomUUID(), body, async () => exists);

    await expect(save(false)).rejects.toMatchObject({ statusCode: 404 });
    const saved = await save(true);
    expect(saved).toMatchObject({ status: 'open' });
    // Later tests count the whole queue.
    await db.query('DELETE FROM reports WHERE id=$1', [saved.id]);
  });

  it('keeps the queue and the log for admins', async () => {
    for (const path of ['/admin/reports', '/admin/audit']) {
      expect((await call(ana, 'GET', path)).status).toBe(403);
      expect((await call('admin', 'GET', path + '?limit=0')).status).toBe(400);
      expect((await call('admin', 'GET', path + '?cursor=bad')).status).toBe(400);
    }
    expect((await call(ana, 'POST', `/admin/reports/${randomUUID()}/resolve`, { decision: 'resolved', reason: 'x' })).status).toBe(403);

    const list = await call('admin', 'GET', '/admin/reports');
    expect(list.body.items).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(ana);
  });

  it('decides a report exactly once, even when two admins press together', async () => {
    const report = (await call(ben, 'POST', '/reports', about(ana, 'Spam'))).body;
    const path = `/admin/reports/${report.id}/resolve`;
    const answers = await Promise.all([
      call('admin', 'POST', path, { decision: 'resolved', reason: 'Warned' }, 'decision-key-000000001'),
      call('admin', 'POST', path, { decision: 'dismissed', reason: 'No problem' }, 'decision-key-000000002'),
    ]);
    expect(answers.map(answer => answer.status).sort()).toEqual([200, 409]);

    const won = answers[0].status === 200 ? 0 : 1;
    const again = await call('admin', 'POST', path,
      won ? { decision: 'dismissed', reason: 'No problem' } : { decision: 'resolved', reason: 'Warned' },
      won ? 'decision-key-000000002' : 'decision-key-000000001');
    expect(again.status).toBe(200);

    const log = await call('admin', 'GET', '/admin/audit');
    expect(log.body.items).toEqual([expect.objectContaining({
      actorId: admin, resourceId: report.id, action: 'report.' + answers[won].body.status,
    })]);
    expect((await call('admin', 'POST', `/admin/reports/${randomUUID()}/resolve`, { decision: 'resolved', reason: 'x' })).status).toBe(404);

    // A closed report no longer stops a new one about the same person.
    expect((await call(ben, 'POST', '/reports', about(ana, 'Spam again'))).status).toBe(201);
  });

  it('limits one person to twenty reports a day and pages without gaps', async () => {
    const sender = randomUUID();
    const results = await Promise.all(Array.from({ length: 22 }, () => call(sender, 'POST', '/reports', about(randomUUID()))));
    expect(results.filter(result => result.status === 201)).toHaveLength(20);
    expect(results.filter(result => result.body.code === 'TOO_MANY_REPORTS')).toHaveLength(2);

    const seen: string[] = [];
    let cursor = '';
    do {
      const page = (await call('admin', 'GET', '/admin/reports?limit=7' + (cursor && '&cursor=' + cursor))).body;
      seen.push(...page.items.map((item: { id: string }) => item.id));
      cursor = page.nextCursor ?? '';
    } while (cursor);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toHaveLength((await db.query('SELECT id FROM reports')).rowCount!);
  });

  it('keeps places and shows members the closest active ones first', async () => {
    const add = (name: string, latitude: number, longitude: number, address = 'Road 1') =>
      call('only:places', 'POST', '/admin/places', { name, address, latitude, longitude });
    const [beach, park, library] = [await add('Beach', 13.05, 80.2824), await add('Park', 13.0067, 80.2206), await add('Library', 13.0827, 80.2707)];
    expect([beach.status, park.status, library.status]).toEqual([201, 201, 201]);
    expect((await add('BEACH', 1, 1)).body.code).toBe('ALREADY_EXISTS');
    expect((await add('Nowhere', 91, 0)).status).toBe(400);

    const names = async (body: object) =>
      (await call(ana, 'POST', '/places/suggestions', body)).body.items.map((item: { name: string }) => item.name);
    expect(await names({})).toEqual(['Beach', 'Library', 'Park']);
    expect(await names({ latitude: 13.0067, longitude: 80.2206 })).toEqual(['Park', 'Beach', 'Library']);
    const near = (await call(ana, 'POST', '/places/suggestions', { latitude: 13.05, longitude: 80.2824 })).body.items;
    expect(near[0]).toEqual({ id: beach.body.id, name: 'Beach', address: 'Road 1', distanceMeters: 0 });
    // One hundredth of a degree of latitude is about 1112 metres everywhere.
    const north = (await call(ana, 'POST', '/places/suggestions', { latitude: 13.06, longitude: 80.2824 })).body.items;
    expect(north.find((item: { name: string }) => item.name === 'Beach').distanceMeters).toBe(1112);

    const { id, ...fields } = beach.body;
    expect((await call('only:places', 'PUT', '/admin/places/' + id, { ...fields, active: false })).body.active).toBe(false);
    expect(await names({})).toEqual(['Library', 'Park']);
    expect((await call('admin', 'GET', '/admin/places')).body.items).toHaveLength(3);
    expect((await call('only:places', 'PUT', '/admin/places/' + randomUUID(), fields)).status).toBe(404);

    for (const body of [{ latitude: 1 }, { latitude: '1', longitude: 2 }, { latitude: 0, longitude: 181 }]) {
      expect((await call(ana, 'POST', '/places/suggestions', body)).status).toBe(400);
    }
    expect((await call('', 'POST', '/places/suggestions', {})).status).toBe(401);
    expect((await call('only:reports', 'GET', '/admin/places')).status).toBe(403);
  });

  it('names regions and organizations and logs who changed them', async () => {
    const who = 'only:organizations';
    expect((await call(who, 'GET', '/admin/regions')).body.items).toEqual([{ code: 'IN', name: 'India' }]);
    expect((await call(who, 'PUT', '/admin/regions/US', { name: 'United States' })).body).toEqual({ code: 'US', name: 'United States' });
    expect((await call(who, 'PUT', '/admin/regions/US', { name: 'USA' })).body.name).toBe('USA');
    expect((await call(who, 'PUT', '/admin/regions/usa', { name: 'USA' })).status).toBe(400);

    const school = await call(who, 'POST', '/admin/organizations', { name: 'Riverside School', region: 'IN' });
    expect(school.status).toBe(201);
    expect((await call(who, 'POST', '/admin/organizations', { name: 'riverside school', region: 'IN' })).status).toBe(409);
    expect((await call(who, 'POST', '/admin/organizations', { name: 'Riverside School', region: 'US' })).status).toBe(201);
    expect((await call(who, 'POST', '/admin/organizations', { name: 'Lost', region: 'ZZ' })).body.code).toBe('UNKNOWN_REGION');
    expect((await call(who, 'PUT', '/admin/organizations/' + school.body.id, { name: 'River High' })).body)
      .toEqual({ id: school.body.id, name: 'River High', region: 'IN' });
    expect((await call(ana, 'GET', '/admin/organizations')).status).toBe(403);

    const log = (await call('admin', 'GET', '/admin/audit?limit=2')).body;
    expect(log.items[0]).toEqual({ id: expect.any(String), actorId: admin, action: 'organization.renamed',
      resourceId: school.body.id, occurredAt: expect.any(String) });
    const older = (await call('admin', 'GET', '/admin/audit?limit=100&cursor=' + log.nextCursor)).body.items;
    expect(older.map((item: { action: string }) => item.action)).toContain('place.added');
    expect(older.some((item: { action: string }) => item.action.startsWith('report.'))).toBe(true);
  });

  it('counts open reports for the dashboard without any id', async () => {
    const open = (await db.query(`SELECT 1 FROM reports WHERE status='open'`)).rowCount!;
    const all = (await db.query('SELECT 1 FROM reports')).rowCount!;
    expect(all).toBeGreaterThan(open);

    expect(await call('only:reports', 'GET', '/admin/totals/reports')).toEqual({
      status: 200,
      cache: 'no-store',
      body: { scope: 'global', totals: { open: { count: open } } },
    });

    for (const who of [ana, 'only:places', 'only:organizations']) {
      const refused = await call(who, 'GET', '/admin/totals/reports');
      expect(refused).toMatchObject({ status: 403, cache: 'no-store' });
      expect(refused.body).not.toHaveProperty('totals');
    }
  });
});
