import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  AnnouncementConsumer,
  receiveAnnouncement,
  receiveEventChange,
  receiveReminder,
} from '../services/notifications/src/announcements.js';
import { closePool, getPool } from '../services/notifications/src/db.js';

// Keep the existing deterministic cases offline. The integration case uses
// the real stream implementation with a unique stream key for each test run.
const stream = vi.hoisted(() => ({
  entries: [] as { id: string; body: string }[],
  acked: [] as string[],
  key: '',
}));

vi.mock('../packages/events/stream.js', async importOriginal => {
  const real = await importOriginal<typeof import('../packages/events/stream.js')>();
  return {
    EventStream: function (url: string, name: string, group: string) {
      if (url !== 'redis://unused') {
        expect(name).toBe('events.events');
        return new real.EventStream(url, stream.key, group);
      }
      return {
        async ready() {},
        async group() {},
        async recover() { return { cursor: '0-0', entries: [] }; },
        async read() { return stream.entries.filter(entry => !stream.acked.includes(entry.id)); },
        async ack(id: string) { stream.acked.push(id); },
        close() {},
      };
    },
  };
});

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

  it.skipIf(!process.env.ANNOUNCEMENT_TEST_VALKEY_URL)(
    'recovers failed roster lookups and acknowledges duplicate entries after persistence',
    async () => {
      const url = process.env.ANNOUNCEMENT_TEST_VALKEY_URL!;
      const address = new URL(url);
      if (address.protocol !== 'redis:' || !['localhost', '127.0.0.1'].includes(address.hostname)) {
        throw Error('Use a loopback Valkey fixture');
      }
      vi.stubEnv('EVENTS_LOCAL_FIXTURE', '1');
      const redis = new Redis(url, { maxRetriesPerRequest: 0, retryStrategy: () => null });
      stream.key = 'announcement-test-' + randomUUID();
      const group = 'notifications-announcements-v1';
      const user = randomUUID();
      const event = {
        id: randomUUID(), subject: randomUUID(), requestId: randomUUID(),
        source: 'events', type: 'event.announce_requested', version: 1,
        occurredAt: new Date().toISOString(),
        data: { groupId: randomUUID(), eventId: randomUUID(), occurrenceId: randomUUID() },
      };
      const roster = vi.fn().mockRejectedValueOnce(Error('Groups unavailable'))
        .mockResolvedValue([event.subject, user, user]);
      const consumer = new AnnouncementConsumer(url, roster, async () => false);
      try {
        const id = await redis.xadd(stream.key, '*', 'event', JSON.stringify(event));
        await expect(consumer.tick()).rejects.toThrow('pending retry');
        expect((await redis.xpending(stream.key, group))[0]).toBe(1);
        const receipts = () => getPool().query(
          'SELECT envelope_id FROM announcement_receipts WHERE envelope_id=$1', [event.id],
        );
        expect((await receipts()).rowCount).toBe(0);
        // Simulate a crashed worker without sleeping for the 60 second reclaim interval.
        await redis.call('XCLAIM', stream.key, group, 'abandoned', '0', id!, 'IDLE', '60001');
        expect(await consumer.tick()).toBe(1);
        expect((await receipts()).rowCount).toBe(1);
        await redis.xadd(stream.key, '*', 'event', JSON.stringify(event));
        expect(await consumer.tick()).toBe(1);
        expect((await redis.xpending(stream.key, group))[0]).toBe(0);
        expect(roster).toHaveBeenCalledTimes(2);
        expect(roster).toHaveBeenCalledWith(event.data.groupId, event.subject);
        const saved = await getPool().query(
          'SELECT user_id,kind FROM notifications WHERE group_id=$1', [event.data.groupId],
        );
        expect(saved.rows).toEqual([{ user_id: user, kind: event.type }]);
      } finally {
        consumer.close();
        vi.unstubAllEnvs();
        await redis.del(stream.key).finally(() => redis.disconnect());
      }
    },
  );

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
    ['edit', receiveEventChange, 'event.updated'],
    ['cancellation', receiveEventChange, 'event.cancelled'],
  ] as const)('%s rolls back failed delivery and gates concurrent retries and duplicate occurrences', async (_label, receive, type) => {
    const groupId = randomUUID();
    const excluded = type === 'event.reminder_due' ? [] : [randomUUID()];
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

  it.each([
    ['event.updated', 'Group event updated'],
    ['event.cancelled', 'Group event cancelled'],
  ])('delivers %s from the stream as one inbox row, asking Groups on behalf of the actor', async (type, title) => {
    const groupId = randomUUID();
    const actor = randomUUID();
    const user = randomUUID();
    const event = {
      id: randomUUID(), source: 'events', type, version: 1,
      subject: actor, requestId: randomUUID(), occurredAt: new Date().toISOString(),
      data: { groupId, eventId: randomUUID(), occurrenceId: randomUUID() },
    };
    stream.entries = [{ id: type, body: JSON.stringify(event) }];

    // Groups leaves out blocked people itself, once it knows who caused the notice.
    let groupsDown = true;
    const currentMembers = vi.fn(async () => {
      if (groupsDown) throw Error('Groups unavailable');
      return [actor, user];
    });
    const consumer = new AnnouncementConsumer('redis://unused', currentMembers, async () => false);

    await expect(consumer.tick()).rejects.toThrow('pending retry');
    expect(stream.acked).not.toContain(type);

    groupsDown = false;
    await consumer.tick();
    expect(stream.acked).toContain(type);
    expect(currentMembers).toHaveBeenCalledWith(groupId, actor);

    const saved = await getPool().query('SELECT user_id,title,kind FROM notifications WHERE group_id=$1', [groupId]);
    expect(saved.rows).toEqual([{ user_id: user, title, kind: type }]);
  });

  it('refuses a change notice that carries the event title', async () => {
    const groupId = randomUUID();
    await expect(receiveEventChange({
      id: randomUUID(), source: 'events', type: 'event.updated', version: 1,
      subject: randomUUID(), requestId: randomUUID(), occurredAt: new Date().toISOString(),
      data: { groupId, eventId: randomUUID(), occurrenceId: randomUUID(), title: 'Secret party' },
    }, async () => [randomUUID()])).rejects.toThrow('Invalid event notification');
  });
});
