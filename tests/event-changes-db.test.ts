import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventAnnouncementOutbox } from '../services/events/src/outbox.js';
import { validate } from '../services/notifications/src/stream.js';

const who = vi.hoisted(() => ({ userId: '' }));

// Tokens are checked elsewhere; here the test chooses who is asking.
vi.mock('../packages/member-auth/requests.js', () => ({
  installMembers: () => {},
  memberMode: () => false,
  memberFor: () => ({ userId: who.userId }),
}));

import { register } from '../services/events/src/routes.js';

const url = process.env.EVENTS_TEST_URL;
const hour = 3_600_000;

type Change = { status: number; body: Record<string, unknown> & { version: number; code?: string } };

describe.skipIf(!url)('editing and cancelling events on PostgreSQL', () => {
  const schema = 'event_changes_' + randomUUID().replaceAll('-', '');
  const organizer = randomUUID();
  const member = randomUUID();
  const owner = randomUUID();
  const outsider = randomUUID();
  let db: pg.Pool;
  let app: FastifyInstance;
  let group: string;
  let eventId: string;

  // Whole hours from now, so reminders of a new event are still in the future.
  const start = new Date(Math.ceil(Date.now() / hour) * hour + 48 * hour);
  const later = new Date(start.getTime() + 24 * hour);

  const details = {
    title: 'Picnic',
    startsAt: start.toISOString(),
    timeZone: 'Asia/Kolkata',
    place: 'Park',
    reminderMinutes: [60, 15],
  };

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
      membership: async (userId: string) => ({
        active: userId !== outsider,
        groupFeaturesAvailable: true,
        role: userId === owner ? 'owner' : 'member',
        region: 'IN',
      }),
    } as never);
  });

  beforeEach(async () => {
    // The reminder worker looks at every event, so leave only this test's own.
    await db.query('TRUNCATE events CASCADE');
    group = randomUUID();
    const created = await call(organizer, 'POST', '', details);
    expect(created.status).toBe(201);
    eventId = String(created.body.id);
  });

  afterEach(async () => {
    await db.query(`UPDATE events_policy SET settings='{"enabled":true}' WHERE scope='global'`);
    await db.query('UPDATE event_announce_outbox SET published_at=now()');
  });

  afterAll(async () => {
    await app.close();
    await db.query('DROP SCHEMA ' + schema + ' CASCADE');
    await db.end();
  });

  /** Send one request as somebody, with a fresh retry key unless the test names one. */
  async function call(
    userId: string,
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    payload?: object,
    key: string = randomUUID(),
  ): Promise<Change> {
    who.userId = userId;
    const response = await app.inject({
      method, url: `/v1/groups/${group}/events${path}`, payload, headers: { 'idempotency-key': key },
    });

    return { status: response.statusCode, body: response.json() };
  }

  const edit = (userId: string, changes: object = {}, version = 1, key?: string) =>
    call(userId, 'PUT', '/' + eventId, { ...details, ...changes, version }, key);

  const cancel = (userId: string, key?: string) =>
    call(userId, 'POST', `/${eventId}/cancel`, undefined, key);

  /** Types of the messages queued for this event. */
  const queued = async () => (await db.query<{ type: string }>(
    `SELECT payload->>'type' AS type FROM event_announce_outbox
     WHERE payload->'data'->>'eventId'=$1 ORDER BY created_at`, [eventId],
  )).rows.map(row => row.type);

  /** What open screens were told about this event. */
  const screenChanges = async () => (await db.query<{ action: string }>(
    `SELECT payload->'data'->>'action' AS action FROM event_event_outbox
     WHERE payload->>'type'='event.changed' AND payload->'data'->>'eventId'=$1 ORDER BY created_at`, [eventId],
  )).rows.map(row => row.action);

  it('tells open screens about each real change, and nothing about repeats', async () => {
    const answer = () => call(member, 'PUT', `/${eventId}/rsvp`, { choice: 'yes' });

    await answer();
    await answer();
    await edit(organizer, { reminderMinutes: [15, 60] });
    await edit(organizer, { title: 'Lunch' });
    await edit(organizer, { title: 'Brunch' }, 2);
    await cancel(organizer);
    await cancel(owner);

    // Both quick edits are sent, although only one notice per minute goes to members.
    expect(await screenChanges()).toEqual(['created', 'rsvp', 'updated', 'updated', 'cancelled']);
  });

  /** Reminder rows as [minutes before, due time, already sent]. */
  const reminders = async () => (await db.query<{ minutes: number; due: Date; sent: boolean }>(
    `SELECT reminder_minutes AS minutes,due_at AS due,transferred_at IS NOT NULL AS sent
     FROM event_reminder_schedule WHERE event_id=$1 ORDER BY reminder_minutes DESC`, [eventId],
  )).rows.map(row => [row.minutes, row.due.toISOString(), row.sent]);

  /** The ids inside the newest reminder message for this event. */
  const newestReminder = async () => (await db.query(
    `SELECT payload->'data' AS data FROM event_announce_outbox
     WHERE payload->>'type'='event.reminder_due' AND payload->'data'->>'eventId'=$1
     ORDER BY created_at DESC LIMIT 1`, [eventId],
  )).rows[0].data;

  const before = (time: Date, minutes: number) =>
    new Date(time.getTime() - minutes * 60_000).toISOString();

  it('lets only the organizer and a circle owner edit or cancel', async () => {
    for (const change of [edit(member, { title: 'Mine' }), cancel(member)]) {
      expect(await change).toMatchObject({ status: 403, body: { code: 'EVENT_MANAGER_REQUIRED' } });
    }
    expect(await edit(outsider)).toMatchObject({ status: 403, body: { code: 'ACCESS_DENIED' } });
    expect(await cancel(outsider)).toMatchObject({ status: 403, body: { code: 'ACCESS_DENIED' } });
    expect(await queued()).toEqual([]);

    expect(await edit(organizer, { title: 'Lunch' })).toMatchObject({
      status: 200, body: { version: 2, canManage: true, details: { title: 'Lunch' } },
    });
    expect(await edit(owner, { title: 'Dinner' }, 2)).toMatchObject({ status: 200, body: { version: 3 } });
    expect(await cancel(owner)).toMatchObject({ status: 200, body: { version: 4 } });
  });

  it('tells each viewer whether they may manage the event', async () => {
    for (const [user, canManage] of [[organizer, true], [owner, true], [member, false]] as const) {
      expect((await call(user, 'GET', '/' + eventId)).body.canManage).toBe(canManage);
      expect((await call(user, 'GET', '')).body.items).toMatchObject([{ id: eventId, canManage, version: 1 }]);
      const answered = await call(user, 'PUT', `/${eventId}/rsvp`, { choice: 'yes' });
      expect(answered.body.canManage).toBe(canManage);
    }
  });

  it('refuses an edit made from an old version, even when two arrive together', async () => {
    const results = await Promise.all([
      edit(organizer, { place: 'Beach' }), edit(owner, { place: 'Museum' }),
    ]);
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    expect(results.find(result => result.status === 409)?.body.code).toBe('VERSION_CONFLICT');
    expect(await queued()).toEqual(['event.updated']);
  });

  it('applies a retried edit once and refuses the same key for something else', async () => {
    const key = randomUUID();
    const [first, second] = await Promise.all([
      edit(organizer, { title: 'Lunch' }, 1, key), edit(organizer, { title: 'Lunch' }, 1, key),
    ]);
    expect(first).toMatchObject({ status: 200, body: { version: 2 } });
    expect(second).toEqual(first);
    expect(await queued()).toEqual(['event.updated']);

    for (const reused of [edit(organizer, { title: 'Other' }, 2, key), cancel(organizer, key)]) {
      expect(await reused).toMatchObject({ status: 409, body: { code: 'IDEMPOTENCY_CONFLICT' } });
    }

    // A lost answer is still confirmed after an admin turns events off.
    await db.query(`UPDATE events_policy SET settings='{"enabled":false}' WHERE scope='global'`);
    expect((await edit(organizer, { title: 'Lunch' }, 1, key)).status).toBe(200);
  });

  it('refuses edits but allows cancelling while events are turned off', async () => {
    await db.query(`UPDATE events_policy SET settings='{"enabled":false}' WHERE scope='global'`);
    expect(await edit(organizer, { title: 'Lunch' })).toMatchObject({ status: 403, body: { code: 'FEATURE_DISABLED' } });
    expect((await cancel(organizer)).status).toBe(200);
  });

  it('keeps answers and moves every reminder, sent or not, when the time changes', async () => {
    await call(member, 'PUT', `/${eventId}/rsvp`, { choice: 'yes' });
    expect(await reminders()).toEqual([[60, before(start, 60), false], [15, before(start, 15), false]]);

    const outbox = new EventAnnouncementOutbox(db);
    expect(await outbox.scheduleReminders(new Date(before(start, 60)))).toBe(1);
    const sent = await newestReminder();
    const halfHourBefore = new Date(before(start, 30));
    expect(await outbox.canDeliverReminder(sent, halfHourBefore)).toBe(true);

    const moved = await edit(organizer, { startsAt: later.toISOString(), reminderMinutes: [60, 15, 0] });
    expect(moved.body.rsvpCounts).toEqual({ yes: 1, no: 0, maybe: 0 });
    expect(await reminders()).toEqual([
      [60, before(later, 60), false], [15, before(later, 15), false], [0, later.toISOString(), false],
    ]);

    // The message for the old time may still be waiting in the outbox or Valkey.
    expect(await outbox.canDeliverReminder(sent, halfHourBefore)).toBe(false);

    // The new reminders still go out at the new time.
    expect(await outbox.scheduleReminders(new Date(before(start, 15)))).toBe(0);
    for (const minutes of [60, 15]) {
      const due = new Date(before(later, minutes));
      expect(await outbox.scheduleReminders(due)).toBe(1);
      expect(await outbox.canDeliverReminder(await newestReminder(), due)).toBe(true);
    }
  });

  /** Replace the test event with one whose only reminder, an hour before, was just sent. */
  async function sentReminder(outbox: EventAnnouncementOutbox) {
    const soon = new Date(Date.now() + 50 * 60_000);
    const created = await call(organizer, 'POST', '', {
      ...details, startsAt: soon.toISOString(), reminderMinutes: [60],
    });
    eventId = String(created.body.id);
    expect(await outbox.scheduleReminders()).toBe(1);

    return { soon, sent: await newestReminder() };
  }

  it('reminds again when an event is postponed after its only reminder was sent', async () => {
    const outbox = new EventAnnouncementOutbox(db);
    const { soon, sent } = await sentReminder(outbox);
    const nextWeek = new Date(soon.getTime() + 7 * 24 * hour);

    await edit(organizer, { startsAt: nextWeek.toISOString(), reminderMinutes: [60] });
    expect(await reminders()).toEqual([[60, before(nextWeek, 60), false]]);
    expect(await outbox.canDeliverReminder(sent)).toBe(false);
    expect(await outbox.scheduleReminders()).toBe(0);

    const due = new Date(before(nextWeek, 60));
    expect(await outbox.scheduleReminders(due)).toBe(1);

    // Notifications skips an occurrence it has already seen, so this one must be new.
    const next = await newestReminder();
    expect(next.occurrenceId).not.toBe(sent.occurrenceId);
    expect(await outbox.canDeliverReminder(next, due)).toBe(true);
    expect(await outbox.canDeliverReminder(sent, due)).toBe(false);
  });

  it('does not repeat a sent reminder after a small shift', async () => {
    const outbox = new EventAnnouncementOutbox(db);
    const { soon } = await sentReminder(outbox);
    const shifted = new Date(soon.getTime() + 5 * 60_000);

    await edit(organizer, { startsAt: shifted.toISOString(), reminderMinutes: [60] });
    expect(await reminders()).toEqual([[60, before(soon, 60), true]]);
    expect(await outbox.scheduleReminders()).toBe(0);

    // The kept row must not block a reminder if the event is postponed later.
    await edit(organizer, { startsAt: later.toISOString(), reminderMinutes: [60] }, 2);
    expect(await reminders()).toEqual([[60, before(later, 60), false]]);
  });

  it('saves quick edits but sends one notice per minute, and always tells about a cancellation', async () => {
    await edit(organizer, { title: 'Lunch' });
    expect(await edit(owner, { title: 'Dinner' }, 2)).toMatchObject({
      status: 200, body: { version: 3, details: { title: 'Dinner' } },
    });
    expect(await queued()).toEqual(['event.updated']);

    // Another event in the same circle has its own minute.
    const first = eventId;
    eventId = String((await call(organizer, 'POST', '', details)).body.id);
    await edit(organizer, { title: 'Other' });
    expect(await queued()).toEqual(['event.updated']);
    eventId = first;

    // Age the notice instead of waiting for a minute.
    await db.query(
      `UPDATE event_announce_outbox SET created_at=now()-interval '61 seconds'
       WHERE payload->'data'->>'eventId'=$1`, [eventId],
    );
    await edit(organizer, { title: 'Supper' }, 3);
    await cancel(organizer);
    expect(await queued()).toEqual(['event.updated', 'event.updated', 'event.cancelled']);
  });

  it('drops an already queued reminder that the edit removed, without touching the rest', async () => {
    const outbox = new EventAnnouncementOutbox(db);
    const due = new Date(before(start, 60));
    await outbox.scheduleReminders(due);
    const sent = await newestReminder();

    await edit(organizer, { reminderMinutes: [15] });
    expect(await outbox.canDeliverReminder(sent, due)).toBe(false);
    expect(await reminders()).toEqual([[60, before(start, 60), true], [15, before(start, 15), false]]);
  });

  it('keeps the schedule for a new title and stays silent when nothing changed', async () => {
    const occurrences = async () =>
      (await db.query('SELECT occurrence_id FROM event_reminder_schedule WHERE event_id=$1 ORDER BY 1', [eventId])).rows;
    const saved = await occurrences();

    const same = await edit(organizer, { reminderMinutes: [15, 60] });
    expect(same).toMatchObject({ status: 200, body: { version: 1 } });
    expect(await queued()).toEqual([]);

    await edit(organizer, { title: 'Lunch' });
    expect(await occurrences()).toEqual(saved);
  });

  it('cancels once, keeps the event visible and removes unsent reminders', async () => {
    const outbox = new EventAnnouncementOutbox(db);
    const due = new Date(before(start, 60));
    await outbox.scheduleReminders(due);
    const sent = await newestReminder();

    const key = randomUUID();
    const first = await cancel(organizer, key);
    expect(first).toMatchObject({ status: 200, body: { version: 2, cancelledAt: expect.any(String) } });
    expect(await cancel(organizer, key)).toEqual(first);
    expect(await cancel(owner)).toMatchObject({ status: 200, body: { version: 2, cancelledAt: first.body.cancelledAt } });

    expect(await queued()).toEqual(['event.reminder_due', 'event.cancelled']);
    expect(await reminders()).toEqual([[60, before(start, 60), true]]);
    expect(await outbox.canDeliverReminder(sent, due)).toBe(false);
    expect((await call(member, 'GET', '')).body.items).toMatchObject([{ id: eventId, cancelledAt: first.body.cancelledAt }]);
    expect((await db.query('SELECT cancelled_by FROM events WHERE id=$1', [eventId])).rows).toEqual([{ cancelled_by: organizer }]);
  });

  it('answers 409 for replies, announcements, calls and edits on a cancelled event', async () => {
    await cancel(organizer);
    const refused = [
      await call(member, 'PUT', `/${eventId}/rsvp`, { choice: 'yes' }),
      await call(member, 'POST', `/${eventId}/announce`, { action: 'notify' }),
      await call(member, 'POST', `/${eventId}/call`, { mode: 'audio' }),
      await edit(organizer, { title: 'Back on' }, 2),
    ];
    for (const result of refused) expect(result).toMatchObject({ status: 409, body: { code: 'EVENT_CANCELLED' } });
  });

  it('publishes notices that match the contract and never contain the title', async () => {
    await edit(organizer, { title: 'Secret party' });
    await cancel(owner);
    const bodies: string[] = [];
    await new EventAnnouncementOutbox(db).tick(async body => { bodies.push(body); });

    const notices = bodies.map(body => JSON.parse(body)).filter(notice => notice.data.eventId === eventId);
    expect(notices.map(notice => [notice.type, notice.subject])).toEqual([
      ['event.updated', organizer], ['event.cancelled', owner],
    ]);
    for (const notice of notices) expect(validate(notice)).toBe(true);
    expect(bodies.join()).not.toContain('Secret party');
  });

  it('rejects incomplete input, short keys and events of another circle', async () => {
    const path = '/' + eventId;
    for (const body of [
      details,
      { ...details, version: 1, reminderMinutes: undefined },
      { ...details, version: 0 },
      { ...details, version: 1, title: '  ' },
      { ...details, version: 1, timeZone: 'Mars/Base' },
      { ...details, version: 1, sourcePollId: randomUUID() },
    ]) expect((await call(organizer, 'PUT', path, body)).status).toBe(400);
    expect((await edit(organizer, {}, 1, 'short')).status).toBe(400);
    expect((await cancel(organizer, 'short')).status).toBe(400);

    group = randomUUID();
    expect(await edit(owner, { title: 'Stolen' })).toMatchObject({ status: 404, body: { code: 'EVENT_NOT_FOUND' } });
    expect((await cancel(owner)).status).toBe(404);
  });
});
