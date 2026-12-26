import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { validGrant } from '../packages/member-auth/admin.js';
import { MemberError } from '../packages/member-auth/server.js';
import { createService } from '../packages/server/index.js';
import { register } from '../services/admin/src/routes.js';

const url = process.env.ADMIN_TEST_URL;
const [ana, ben, admin] = [randomUUID(), randomUUID(), randomUUID()];

it('gives the reports permission only to global admins', () => {
  expect(validGrant({ domain: 'reports', type: 'global' })).toBe(true);
  expect(validGrant({ domain: 'reports', type: 'region', id: 'IN' })).toBe(false);
});

describe.skipIf(!url)('reports on PostgreSQL', () => {
  const schema = 'admin_' + randomUUID().replaceAll('-', '');
  let db: pg.Pool;
  let app: FastifyInstance;

  beforeAll(async () => {
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    db = new pg.Pool({ connectionString: url, options: '-c search_path=' + schema });
    await db.query('CREATE SCHEMA ' + schema);
    await db.query(readFileSync('services/admin/migrations/001_reports.sql', 'utf8'));
    app = createService('admin', instance =>
      register(instance, {
        pool: db,
        member: request => request.headers['x-member'] as string | undefined,
        admin: request => {
          if (request.headers['x-admin'] !== 'yes') throw new MemberError(403, 'ADMIN_SCOPE_DENIED');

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
  async function call(who: string, method: 'GET' | 'POST', path: string, payload?: object, key = randomUUID() as string) {
    const response = await app.inject({
      method,
      url: '/v1' + path,
      payload,
      headers: { 'idempotency-key': key, ...(who === 'admin' ? { 'x-admin': 'yes' } : who ? { 'x-member': who } : {}) },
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
});
