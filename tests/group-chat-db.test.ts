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

it.skipIf(!process.env.GROUPS_TEST_URL)('keeps a circle chat private, retry-safe, limited and erasable', async () => {
  const schema = 'test_' + randomUUID().replaceAll('-', '');
  const url = new URL(process.env.GROUPS_TEST_URL!);
  url.searchParams.set('options', '-c search_path=' + schema);
  vi.stubEnv('DATABASE_URL', url.href);
  vi.stubEnv('CIRCLEUP_LOCAL', '1');
  vi.stubEnv('GROUP_EVENTS_ENABLED', '1');
  const app = createService('groups', register);
  const db = getPool();
  let schemaCreated = false;

  /** One request as demo user 1-3. */
  const api = async (user: number, method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown, key: string = randomUUID()) => {
    const response = await app.inject({
      method,
      url: '/v1/groups/' + path,
      headers: { authorization: 'Bearer local-' + user, ...(method === 'POST' ? { 'idempotency-key': key } : {}) },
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

    const [circle, other] = [randomUUID(), randomUUID()];
    await db.query(`INSERT INTO groups(id,name,region) VALUES($1,'Friends','IN'),($2,'Others','IN')`, [circle, other]);
    await db.query(
      `INSERT INTO memberships(group_id,user_id,role) VALUES($1,$3,'owner'),($1,$4,'member'),($2,$5,'owner')`,
      [circle, other, person(1), person(2), person(3)],
    );
    const path = circle + '/messages';
    const outbox = async () =>
      (await db.query(`SELECT payload FROM group_event_outbox WHERE payload->>'type'='chat.changed'`)).rows;

    // A retry with the same key posts once; the same key with other text is refused.
    const key = randomUUID();
    const sent = await api(2, 'POST', path, { body: '  Hello  ' }, key);
    expect(sent).toMatchObject({ status: 201, body: { senderId: person(2), body: 'Hello' } });
    expect((await api(2, 'POST', path, { body: 'Hello' }, key)).body.id).toBe(sent.body.id);
    expect((await api(2, 'POST', path, { body: 'Changed' }, key)).status).toBe(409);
    expect((await api(1, 'GET', path)).body).toEqual({ items: [sent.body], typing: [], readBy: [] });

    // The event says only that this chat changed.
    expect(await outbox()).toMatchObject([{ payload: { source: 'groups', data: { groupId: circle } } }]);
    expect(JSON.stringify(await outbox())).not.toContain('Hello');

    // People outside the circle can do nothing, and cannot reach a message through their own circle.
    expect((await api(3, 'GET', path)).status).toBe(404);
    expect((await api(3, 'POST', path, { body: 'Hi' })).status).toBe(404);
    expect((await api(3, 'DELETE', path + '/' + sent.body.id)).status).toBe(404);
    await api(3, 'DELETE', other + '/messages/' + sent.body.id);
    expect((await api(1, 'GET', path)).body.items).toHaveLength(1);

    for (const body of ['   ', 'a\0b', 'x'.repeat(2001)]) {
      expect((await api(1, 'POST', path, { body })).status).toBe(400);
    }
    expect((await api(1, 'POST', path, { body: 'Hi' }, 'short')).status).toBe(400);
    expect((await api(1, 'GET', path + '?cursor=1;drop')).status).toBe(400);

    // A member deletes only their own message, the owner anyone's; repeating it is harmless.
    const fromOwner = (await api(1, 'POST', path, { body: 'From the owner' })).body;
    expect((await api(2, 'DELETE', path + '/' + fromOwner.id)).status).toBe(403);
    expect((await api(1, 'DELETE', path + '/' + sent.body.id)).status).toBe(204);
    expect((await api(1, 'DELETE', path + '/' + sent.body.id)).status).toBe(204);
    expect(await outbox()).toHaveLength(3);

    // Pages meet without a gap or a repeat.
    await db.query(
      `INSERT INTO group_messages(group_id,sender_id,body,request_key,created_at)
       SELECT $1,$2,'old '||n,'seeded-key-number-'||n,now()-interval '1 day' FROM generate_series(1,60) n`,
      [circle, person(2)],
    );
    const newest = (await api(1, 'GET', path)).body;
    const older = (await api(1, 'GET', path + '?cursor=' + newest.nextCursor)).body;
    expect([newest.items.length, older.items.length, older.nextCursor]).toEqual([50, 11, undefined]);
    expect(new Set([...newest.items, ...older.items].map(item => item.id)).size).toBe(61);
    expect(newest.items[0].body).toBe('old 60');

    // A block hides that person's messages from the blocker only.
    await db.query('INSERT INTO member_blocks(blocker_id,blocked_id) VALUES($1,$2)', [person(1), person(2)]);
    expect((await api(1, 'GET', path)).body.items).toEqual([fromOwner]);
    expect((await api(2, 'GET', path)).body.items).toHaveLength(50);

    // Twenty a minute, even when they all arrive together.
    const burst = await Promise.all(Array.from({ length: 22 }, () => api(2, 'POST', path, { body: 'spam' })));
    expect(burst.filter(result => result.status === 201)).toHaveLength(20);
    expect(burst.filter(result => result.status === 429)).toHaveLength(2);

    expect((await memberExport(db, person(1))).messages).toMatchObject([{ circleName: 'Friends', body: 'From the owner' }]);
    await eraseMember(db, person(2));
    expect((await db.query('SELECT DISTINCT sender_id FROM group_messages')).rows).toEqual([{ sender_id: person(1) }]);
    expect((await api(2, 'GET', path)).status).toBe(404);

    // A text message has no photoId at all.
    expect(sent.body).not.toHaveProperty('photoId');
    expect(fromOwner).not.toHaveProperty('photoId');

    // A photo can be sent alone or with text, and is returned by the send and the read.
    const [photo, second] = [randomUUID(), randomUUID()];
    const photoKey = randomUUID();
    const alone = await api(1, 'POST', path, { photoId: photo.toUpperCase() }, photoKey);
    expect(alone).toMatchObject({ status: 201, body: { body: '', photoId: photo } });
    const both = await api(1, 'POST', path, { body: ' Look ', photoId: second });
    expect(both).toMatchObject({ status: 201, body: { body: 'Look', photoId: second } });
    expect((await api(1, 'GET', path)).body.items.slice(0, 2)).toEqual([both.body, alone.body]);

    for (const refused of [{}, { body: '   ' }, { photoId: 'nope' }, { photoId: 'urn:uuid:' + photo }]) {
      expect((await api(1, 'POST', path, refused)).status).toBe(400);
    }

    // A repeated key answers the first message only for the same text and photo.
    expect(await api(1, 'POST', path, { body: '', photoId: photo }, photoKey)).toEqual(alone);
    expect((await api(1, 'POST', path, { photoId: second }, photoKey)).status).toBe(409);
    expect((await api(1, 'POST', path, { body: 'Look' }, photoKey)).status).toBe(409);
    expect((await api(1, 'POST', path, { body: 'Look', photoId: photo }, photoKey)).status).toBe(409);
    expect(
      (await db.query('SELECT count(*)::int AS count FROM group_messages WHERE request_key=$1', [photoKey])).rows,
    ).toEqual([{ count: 1 }]);
    expect((await api(3, 'POST', path, { photoId: photo })).status).toBe(404);

    // The data download names the photo of each photo message.
    const exported = (await memberExport(db, person(1))).messages;
    expect(exported.slice(0, 2)).toMatchObject([{ body: 'Look', photoId: second }, { body: '', photoId: photo }]);
    expect(exported.at(-1)).not.toHaveProperty('photoId');

    // A closed circle's chat is closed too.
    await db.query('UPDATE groups SET is_disabled=true,closed_at=now() WHERE id=$1', [circle]);
    expect((await api(1, 'GET', path)).status).toBe(404);
    expect((await api(1, 'POST', path, { body: 'Hi' })).status).toBe(404);
  } finally {
    if (schemaCreated) await db.query(`DROP SCHEMA ${schema} CASCADE`);
    await app.close();
    vi.unstubAllEnvs();
  }
});
