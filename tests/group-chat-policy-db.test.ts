import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import pg from 'pg';
import { expect, it, vi } from 'vitest';
import { register } from '../services/groups/src/routes.js';
import { getPool } from '../services/groups/src/db.js';
import { createService } from '../packages/server/index.js';

const memberId = (n: number) =>
  [8, 4, 3, 3, 12].map((length, i) =>
    (i === 2 ? '4' : i === 3 ? '8' : '') + String(n).repeat(length),
  ).join('-');

it.skipIf(!process.env.GROUPS_TEST_URL)('enforces the effective chat policy without deleting stored messages', async () => {
  const schema = 'test_' + randomUUID().replaceAll('-', '');
  const url = new URL(process.env.GROUPS_TEST_URL!);
  url.searchParams.set('options', '-c search_path=' + schema);
  vi.stubEnv('DATABASE_URL', url.href);
  vi.stubEnv('CIRCLEUP_LOCAL', '1');
  vi.stubEnv('GROUP_EVENTS_ENABLED', '1');
  const app = createService('groups', register);
  const db = getPool();
  const admin = new pg.Pool({ connectionString: process.env.GROUPS_TEST_URL });
  let created = false;

  const call = async (user: number, method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown, key = randomUUID()) => {
    const response = await app.inject({
      method,
      url: '/v1/groups/' + path,
      headers: {
        authorization: `Bearer local-${user}`,
        ...(method === 'POST' ? { 'idempotency-key': key } : {}),
      },
      payload: body as object,
    });
    return { status: response.statusCode, body: response.body ? response.json() : undefined, type: response.headers['content-type'] };
  };

  try {
    await admin.query('CREATE SCHEMA ' + schema);
    created = true;
    for (const file of readdirSync('services/groups/migrations').filter(name => name.endsWith('.sql')).sort()) {
      await db.query(readFileSync('services/groups/migrations/' + file, 'utf8'));
    }

    const org = randomUUID();
    const group = randomUUID();
    const conversation = group + '/messages';
    await db.query('INSERT INTO groups(id,name,region,organization_id) VALUES($1,$2,$3,$4)', [group, 'Chat policy', 'IN', org]);
    await db.query(
      `INSERT INTO memberships(group_id,user_id,role) VALUES($1,$2,'owner'),($1,$3,'member')`,
      [group, memberId(1), memberId(2)],
    );

    expect((await call(2, 'GET', conversation + '/availability')).body).toEqual({ enabled: true });
    expect((await call(3, 'GET', conversation + '/availability')).status).toBe(404);
    const posted = await call(2, 'POST', conversation, { body: 'kept while chat is off' });
    expect(posted.status).toBe(201);
    const originalId = posted.body.id;

    const currentPolicy = await app.inject({
      method: 'GET',
      url: '/v1/admin/policies/groups?scopeType=global',
      headers: { authorization: 'Bearer local-1' },
    });
    const currentView = currentPolicy.json();
    const updateKey = randomUUID();
    const updateBody = {
      scope: { type: 'global' },
      expectedVersion: currentView.version,
      values: { ...currentView.values, chatEnabled: false },
      reason: 'Disable chat in the DB regression',
    };
    const switchedOff = await app.inject({
      method: 'PUT',
      url: '/v1/admin/policies/groups',
      headers: { authorization: 'Bearer local-1', 'idempotency-key': updateKey },
      payload: updateBody,
    });
    expect(switchedOff.statusCode).toBe(200);
    expect(switchedOff.json().values.chatEnabled).toBe(false);
    expect((await app.inject({
      method: 'PUT',
      url: '/v1/admin/policies/groups',
      headers: { authorization: 'Bearer local-1', 'idempotency-key': updateKey },
      payload: updateBody,
    })).json()).toEqual(switchedOff.json());
    const policyVersion = switchedOff.json().version as string;
    await db.query("UPDATE group_scoped_policy SET settings=jsonb_set(settings,'{chatEnabled}','true') WHERE scope='global'");

    // A send queued behind an exclusive policy write must see the committed off value.
    const blocker = await db.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query("SELECT pg_advisory_xact_lock(hashtext('groups:scoped-policy'))");
      await blocker.query("UPDATE group_scoped_policy SET settings=jsonb_set(settings,'{chatEnabled}','false') WHERE scope='global'");
      const waitingSend = call(2, 'POST', conversation, { body: 'queued while policy turns off' });
      const deadline = Date.now() + 3000;
      let waiting = false;
      while (Date.now() < deadline && !waiting) {
        const result = await admin.query(
          `SELECT 1 FROM pg_locks l JOIN pg_stat_activity a USING(pid)
           WHERE l.locktype='advisory' AND NOT l.granted
             AND a.query LIKE '%pg_advisory_xact_lock_shared%' LIMIT 1`,
        );
        waiting = result.rowCount === 1;
        if (!waiting) await new Promise(resolve => setTimeout(resolve, 20));
      }
      expect(waiting).toBe(true);
      await blocker.query('COMMIT');
      expect((await waitingSend).body).toMatchObject({ code: 'CHAT_DISABLED' });
      expect((await db.query("SELECT count(*)::int AS count FROM group_messages WHERE body='queued while policy turns off'")).rows[0].count).toBe(0);
    } finally {
      await blocker.query('ROLLBACK').catch(() => {});
      blocker.release();
    }
    await db.query("UPDATE group_scoped_policy SET settings=jsonb_set(settings,'{chatEnabled}','true') WHERE scope='global'");

    // An organization override beats region and global; the newest global still remains the fallback.
    await db.query(
      `INSERT INTO group_scoped_policy(scope,revision,settings)
       VALUES('region:IN',101,'{"groupMin":2,"groupMax":20,"joinAgeMin":13,"joinAgeMax":120,"chatEnabled":false}')`,
    );
    expect((await call(2, 'GET', conversation + '/availability')).body).toEqual({ enabled: false });
    await db.query(
      `INSERT INTO group_scoped_policy(scope,revision,settings)
       VALUES($1,102,'{"groupMin":2,"groupMax":20,"joinAgeMin":13,"joinAgeMax":120,"chatEnabled":true}')`,
      ['organization:' + org],
    );
    expect((await call(2, 'GET', conversation + '/availability')).body).toEqual({ enabled: true });

    await db.query("UPDATE group_scoped_policy SET settings=jsonb_set(settings,'{chatEnabled}','false') WHERE scope=$1", ['organization:' + org]);
    const offRead = await call(2, 'GET', conversation);
    expect(offRead).toMatchObject({ status: 403, body: { code: 'CHAT_DISABLED', status: 403 }, type: 'application/problem+json; charset=utf-8' });
    const offSend = await call(2, 'POST', conversation, { body: 'not stored' });
    expect(offSend.body).toMatchObject({ code: 'CHAT_DISABLED' });
    const offDelete = await call(2, 'DELETE', conversation + '/' + originalId);
    expect(offDelete.body).toMatchObject({ code: 'CHAT_DISABLED' });
    expect((await call(2, 'GET', conversation + '/availability')).body).toEqual({ enabled: false });
    expect((await db.query('SELECT id,body FROM group_messages WHERE id=$1', [originalId])).rows).toEqual([
      { id: originalId, body: 'kept while chat is off' },
    ]);

    await db.query("UPDATE group_scoped_policy SET settings=jsonb_set(settings,'{chatEnabled}','true') WHERE scope=$1", ['organization:' + org]);
    expect((await call(2, 'GET', conversation)).body.items.map((item: { id: string }) => item.id)).toContain(originalId);
    expect((await call(2, 'DELETE', conversation + '/' + originalId)).status).toBe(204);
    expect((await call(2, 'DELETE', conversation + '/' + originalId)).status).toBe(204);

    const legacy = { groupMin: 2, groupMax: 20, joinAgeMin: 13, joinAgeMax: 120 };
    await db.query(
      `UPDATE group_scoped_history SET after_values=jsonb_set(after_values,'{values}',$1::jsonb)
       WHERE scope='global' AND revision=1`, [JSON.stringify(legacy)],
    );
    const restored = await app.inject({
      method: 'POST',
      url: '/v1/admin/policies/groups/rollback',
      headers: { authorization: 'Bearer local-1', 'idempotency-key': randomUUID() },
      payload: { scope: { type: 'global' }, version: 'v1', expectedVersion: policyVersion, reason: 'Restore old history' },
    });
    expect(restored.statusCode).toBe(200);
    expect(restored.json().values).toEqual({ ...legacy, chatEnabled: true });

    await db.query(
      `UPDATE group_scoped_history SET after_values=jsonb_set(after_values,'{values,chatEnabled}','"yes"')
       WHERE scope='global' AND revision=1`,
    );
    const rejected = await app.inject({
      method: 'POST',
      url: '/v1/admin/policies/groups/rollback',
      headers: { authorization: 'Bearer local-1', 'idempotency-key': randomUUID() },
      payload: { scope: { type: 'global' }, version: 'v1', expectedVersion: restored.json().version, reason: 'Reject invalid history' },
    });
    expect(rejected.statusCode).toBe(400);
    expect(Number((await db.query("SELECT revision FROM group_scoped_policy WHERE scope='global'")).rows[0].revision))
      .toBe(Number(String(restored.json().version).slice(1)));
  } finally {
    if (created) await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
    await admin.end();
    await app.close();
    vi.unstubAllEnvs();
  }
});
