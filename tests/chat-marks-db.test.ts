import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { getPool } from '../services/groups/src/db.js';
import { eraseMember } from '../services/groups/src/erasure.js';
import { memberExport } from '../services/groups/src/export.js';
import { register } from '../services/groups/src/routes.js';
import { createService } from '../packages/server/index.js';

const person = (n: number) =>
  [8, 4, 3, 3, 12].map((length, i) => (i === 2 ? '4' : i === 3 ? '8' : '') + String(n).repeat(length)).join('-');

it.skipIf(!process.env.GROUPS_TEST_URL)('keeps typing and read marks private, forward-only and short-lived', async () => {
  const schema = 'test_' + randomUUID().replaceAll('-', '');
  const url = new URL(process.env.GROUPS_TEST_URL!);
  url.searchParams.set('options', '-c search_path=' + schema);
  vi.stubEnv('DATABASE_URL', url.href);
  vi.stubEnv('CIRCLEUP_LOCAL', '1');
  vi.stubEnv('GROUP_EVENTS_ENABLED', '1');
  const app = createService('groups', register);
  const db = getPool();
  let schemaCreated = false;

  /** One request as demo user 1-4. */
  const api = async (user: number, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown) => {
    const response = await app.inject({
      method,
      url: '/v1/groups/' + path,
      headers: { authorization: 'Bearer local-' + user, 'idempotency-key': randomUUID() },
      payload: body as object,
    });

    return { status: response.statusCode, body: response.body ? response.json() : undefined };
  };

  try {
    await db.query('CREATE SCHEMA ' + schema);
    schemaCreated = true;
    for (const file of readdirSync('services/groups/migrations').sort()) {
      await db.query(readFileSync('services/groups/migrations/' + file, 'utf8'));
    }

    const circle = randomUUID();
    await db.query(`INSERT INTO groups(id,name,region) VALUES($1,'Friends','IN')`, [circle]);
    await db.query(
      `INSERT INTO memberships(group_id,user_id,role) VALUES($1,$2,'owner'),($1,$3,'member'),($1,$4,'member')`,
      [circle, person(1), person(2), person(3)],
    );
    const path = circle + '/messages';
    const read = (user: number, messageId: string) => api(user, 'PUT', path + '/read', { messageId });
    const typing = (user: number) => api(user, 'POST', path + '/typing');
    const page = async (user: number) => (await api(user, 'GET', path)).body;
    const events = async () =>
      (await db.query(`SELECT count(*)::int AS n FROM group_event_outbox WHERE payload->>'type'='chat.changed'`)).rows[0].n;

    const first = (await api(1, 'POST', path, { body: 'First' })).body;
    const second = (await api(1, 'POST', path, { body: 'Second' })).body;

    // Outsiders learn nothing.
    expect((await read(4, first.id)).status).toBe(404);
    expect((await typing(4)).status).toBe(404);

    // One event when the mark moves, none when it stays, goes back or names no message of this circle.
    let before = await events();
    expect((await read(2, second.id)).status).toBe(204);
    expect((await read(2, second.id)).status).toBe(204);
    expect((await read(2, first.id)).status).toBe(204);
    expect((await read(2, randomUUID())).status).toBe(204);
    expect(await events()).toBe(before + 1);
    expect(await page(1)).toMatchObject({ readBy: [{ userId: person(2), messageId: second.id }], typing: [] });
    // Never the reader themself.
    expect((await page(2)).readBy).toEqual([]);

    // A repeated report changes nothing until little time is left.
    before = await events();
    expect((await typing(2)).status).toBe(204);
    expect((await typing(2)).status).toBe(204);
    expect(await events()).toBe(before + 1);
    expect((await page(1)).typing).toEqual([person(2)]);
    expect((await page(2)).typing).toEqual([]);
    await db.query(`UPDATE chat_typing SET until=now()+interval '3 seconds'`);
    await typing(2);
    expect(await events()).toBe(before + 2);

    // It ends by itself, and at once when the message is sent.
    await db.query('UPDATE chat_typing SET until=now()');
    expect((await page(1)).typing).toEqual([]);
    await typing(2);
    await api(2, 'POST', path, { body: 'Third' });
    expect((await page(1)).typing).toEqual([]);

    // Older pages carry neither field.
    expect(Object.keys((await api(1, 'GET', path + '?cursor=1000000')).body)).toEqual(['items']);

    // A deleted read message leaves the mark on the one before it.
    await api(1, 'DELETE', path + '/' + second.id);
    expect((await page(1)).readBy).toEqual([{ userId: person(2), messageId: first.id }]);

    // A mark older than the whole page is left out.
    await db.query('UPDATE chat_reads SET seq=0 WHERE user_id=$1', [person(2)]);
    expect((await page(1)).readBy).toEqual([]);
    await read(2, first.id);

    // Blocked people and people who left do not appear.
    await read(3, first.id);
    await typing(2);
    await typing(3);
    expect((await page(1)).typing).toEqual([person(2), person(3)]);
    await db.query('INSERT INTO member_blocks(blocker_id,blocked_id) VALUES($1,$2)', [person(1), person(2)]);
    await db.query("UPDATE memberships SET status='left' WHERE user_id=$1", [person(3)]);
    expect(await page(1)).toMatchObject({ typing: [], readBy: [] });

    // Chat turned off refuses both, and stores nothing.
    const rows = (await db.query('SELECT * FROM chat_reads ORDER BY user_id')).rows;
    await db.query(`UPDATE group_scoped_policy SET settings=jsonb_set(settings,'{chatEnabled}','false')`);
    expect(await read(1, first.id)).toMatchObject({ status: 403, body: { code: 'CHAT_DISABLED' } });
    expect(await typing(1)).toMatchObject({ status: 403, body: { code: 'CHAT_DISABLED' } });
    expect((await db.query('SELECT * FROM chat_reads ORDER BY user_id')).rows).toEqual(rows);

    const exported = await memberExport(db, person(2));
    expect(exported.chatReads).toEqual([{ circleName: 'Friends', readAt: expect.any(String) }]);
    await eraseMember(db, person(2));
    for (const table of ['chat_reads', 'chat_typing']) {
      expect((await db.query(`SELECT 1 FROM ${table} WHERE user_id=$1`, [person(2)])).rows).toEqual([]);
    }
  } finally {
    if (schemaCreated) await db.query(`DROP SCHEMA ${schema} CASCADE`);
    await app.close();
    vi.unstubAllEnvs();
  }
});
