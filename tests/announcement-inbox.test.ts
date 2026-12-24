import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { receiveAnnouncement } from '../services/notifications/src/announcements.js';
import { closePool, getPool } from '../services/notifications/src/db.js';

describe.skipIf(!process.env.CU059_TEST_URL)('announcement inbox PostgreSQL', () => {
  const schema = 'cu059_' + randomUUID().replaceAll('-', '');
  const original = process.env.DATABASE_URL;

  beforeAll(async () => {
    const url = new URL(process.env.CU059_TEST_URL!);
    url.searchParams.set('options', '-c search_path=' + schema);
    process.env.DATABASE_URL = url.href;
    const db = getPool();
    await db.query('CREATE SCHEMA ' + schema);
    for (const file of ['001_notification_foundation', '002_delivery', '003_announcements', '004_announcement_quarantine']) {
      await db.query(readFileSync(new URL('../services/notifications/migrations/' + file + '.sql', import.meta.url), 'utf8'));
    }
  });

  afterAll(async () => {
    await getPool().query('DROP SCHEMA ' + schema + ' CASCADE');
    await closePool();
    if (original === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = original;
  });

  it('rolls back failed delivery and gates concurrent retries and duplicate occurrences', async () => {
    const groupId = randomUUID();
    const sender = randomUUID();
    const event = {
      id: randomUUID(), source: 'events', type: 'event.announce_requested', version: 1,
      subject: sender, requestId: randomUUID(), occurredAt: new Date().toISOString(),
      data: { groupId, eventId: randomUUID(), occurrenceId: randomUUID() },
    };
    const user = randomUUID();
    const removed = randomUUID();
    const muted = randomUUID();
    let members = [sender, user, removed, muted];
    const roster = async () => members;
    await expect(receiveAnnouncement({ ...event, extra: true }, roster)).rejects.toThrow();
    const db = getPool();
    const legacy = { ...event, id: randomUUID(), subject: groupId, data: { ...event.data, occurrenceId: randomUUID() } };
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await receiveAnnouncement(legacy, async () => { throw Error('Unexpected roster lookup'); })).toBe(0);
    }
    expect((await db.query('SELECT envelope_id FROM announcement_sender_quarantine')).rows)
      .toEqual([{ envelope_id: legacy.id }]);
    expect((await db.query('SELECT * FROM notifications')).rowCount).toBe(0);
    await db.query('ALTER TABLE notifications ADD CONSTRAINT outage CHECK(false)');
    await expect(receiveAnnouncement(event, roster)).rejects.toThrow();
    expect((await db.query('SELECT * FROM announcement_receipts')).rowCount).toBe(0);
    await db.query('ALTER TABLE notifications DROP CONSTRAINT outage');
    members = [sender, user, user, muted, sender];
    await db.query('INSERT INTO notification_preferences(user_id,muted_group_ids) VALUES($1,$2)',
      [muted, [groupId]]);
    const results = await Promise.all([receiveAnnouncement(event, roster), receiveAnnouncement(event, roster)]);
    expect(results.sort()).toEqual([0, 1]);
    expect(await receiveAnnouncement({ ...event, id: randomUUID() }, async () => {
      throw Error('Roster unavailable');
    })).toBe(0);
    expect((await db.query('SELECT user_id FROM notifications')).rows).toEqual([{ user_id: user }]);
  });
});
