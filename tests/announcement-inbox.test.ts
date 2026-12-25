import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { receiveAnnouncement, receiveReminder } from '../services/notifications/src/announcements.js';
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

  it('quarantines legacy announcements once without looking up members', async () => {
    const groupId = randomUUID();
    const db = getPool();
    const legacy = {
      id: randomUUID(), source: 'events', type: 'event.announce_requested', version: 1,
      subject: groupId, requestId: randomUUID(), occurredAt: new Date().toISOString(),
      data: { groupId, eventId: randomUUID(), occurrenceId: randomUUID() },
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await receiveAnnouncement(legacy, async () => { throw Error('Unexpected roster lookup'); })).toBe(0);
    }
    expect((await db.query('SELECT envelope_id FROM announcement_sender_quarantine')).rows)
      .toEqual([{ envelope_id: legacy.id }]);
    expect((await db.query('SELECT * FROM notifications WHERE group_id=$1', [groupId])).rowCount).toBe(0);
  });

  it.each([
    ['announcement', receiveAnnouncement, 'event.announce_requested'],
    ['reminder', receiveReminder, 'event.reminder_due'],
  ] as const)('%s rolls back failed delivery and gates concurrent retries and duplicate occurrences', async (_label, receive, type) => {
    const groupId = randomUUID();
    const excluded = type === 'event.announce_requested' ? [randomUUID()] : [];
    const event = {
      id: randomUUID(), source: 'events', type, version: 1,
      subject: excluded[0] ?? groupId, requestId: randomUUID(), occurredAt: new Date().toISOString(),
      data: { groupId, eventId: randomUUID(), occurrenceId: randomUUID() },
    };
    const user = randomUUID();
    const removed = randomUUID();
    const muted = randomUUID();
    let members = [removed];
    const roster = async () => members;
    await expect(receive({ ...event, extra: true }, roster)).rejects.toThrow();
    const db = getPool();
    await db.query('ALTER TABLE notifications ADD CONSTRAINT outage CHECK(false) NOT VALID');
    await expect(receive(event, roster)).rejects.toMatchObject({ code: '23514', constraint: 'outage' });
    expect((await db.query('SELECT * FROM announcement_receipts WHERE group_id=$1', [groupId])).rowCount).toBe(0);
    await db.query('ALTER TABLE notifications DROP CONSTRAINT outage');
    members = [...excluded, user, user, muted, ...excluded];
    await db.query('INSERT INTO notification_preferences(user_id,muted_group_ids) VALUES($1,$2)',
      [muted, [groupId]]);
    const results = await Promise.all([receive(event, roster), receive(event, roster)]);
    expect(results.sort()).toEqual([0, 1]);
    expect(await receive({ ...event, id: randomUUID() }, async () => {
      throw Error('Roster unavailable');
    })).toBe(0);
    expect((await db.query('SELECT user_id FROM notifications WHERE group_id=$1', [groupId])).rows).toEqual([{ user_id: user }]);
  });

  it('fans out reminders to the current unmuted roster with reminder title and deduplicates by occurrence', async () => {
    const groupId = randomUUID();
    const user = randomUUID();
    const muted = randomUUID();
    const event = {
      id: randomUUID(), source: 'events', type: 'event.reminder_due', version: 1,
      subject: groupId, requestId: randomUUID(), occurredAt: new Date().toISOString(),
      data: { groupId, eventId: randomUUID(), occurrenceId: randomUUID() },
    };
    const db = getPool();
    await db.query('INSERT INTO notification_preferences(user_id,muted_group_ids) VALUES($1,$2)',
      [muted, [groupId]]);
    const count = await receiveReminder(event, async () => [user, muted, user]);
    expect(count).toBe(1);
    expect((await db.query('SELECT user_id,title,kind FROM notifications WHERE group_id=$1 ORDER BY user_id', [groupId])).rows).toEqual([
      { user_id: user, title: 'Group event reminder', kind: 'event.reminder_due' },
    ]);
    expect(await receiveReminder({ ...event, id: randomUUID() }, async () => {
      throw Error('duplicate should not fetch roster');
    })).toBe(0);
    const concurrent = { ...event, id: randomUUID(), data: { ...event.data, occurrenceId: randomUUID() } };
    await expect(receiveReminder(concurrent, async () => { throw Error('roster unavailable'); })).rejects.toThrow();
    const concurrentResults = await Promise.all([
      receiveReminder(concurrent, async () => [user]), receiveReminder(concurrent, async () => [user]),
    ]);
    expect(concurrentResults.sort()).toEqual([0, 1]);
    expect((await db.query('SELECT count(*)::int AS count FROM notifications WHERE group_id=$1 AND kind=$2',
      [groupId, 'event.reminder_due'])).rows[0].count).toBe(2);
  });
});
