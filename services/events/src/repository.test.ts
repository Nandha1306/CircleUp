import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { EventRepository, type EventInput } from './repository.js';
import { EventAnnouncementOutbox } from './outbox.js';

describe.skipIf(process.env.EVENTS_DB_TEST !== '1')('Events PostgreSQL repository', () => {
  let pool: pg.Pool;
  let repository: EventRepository;
  const schema = 'cu058_' + randomUUID().replaceAll('-', '');
  const group = randomUUID;
  const user = randomUUID;
  const input: EventInput = {
    title: 'Test picnic', startsAt: '2027-01-16T12:00:00+05:30', timeZone: 'Asia/Kolkata', place: 'Test park',
    reminderMinutes: [60],
  };

  beforeAll(async () => {
    if (!process.env.EVENTS_TEST_URL) throw new Error('EVENTS_TEST_URL is required when EVENTS_DB_TEST=1');
    pool = new pg.Pool({ connectionString: process.env.EVENTS_TEST_URL, options: '-c search_path=' + schema });
    await pool.query('CREATE SCHEMA ' + schema);
    await pool.query(readFileSync(new URL('../migrations/001_events.sql', import.meta.url), 'utf8'));
    await pool.query(readFileSync(new URL('../migrations/002_polls.sql', import.meta.url), 'utf8'));
    await pool.query(readFileSync(new URL('../migrations/003_poll_closing.sql', import.meta.url), 'utf8'));
    await pool.query(readFileSync(new URL('../migrations/003_announce.sql', import.meta.url), 'utf8'));
    await pool.query(readFileSync(new URL('../migrations/004_announcement_group_rate.sql', import.meta.url), 'utf8'));
    await pool.query(readFileSync(new URL('../migrations/005_reminders.sql', import.meta.url), 'utf8'));
    await pool.query(readFileSync(new URL('../migrations/006_poll_event.sql', import.meta.url), 'utf8'));
    await pool.query(readFileSync(new URL('../migrations/007_policy_admin.sql', import.meta.url), 'utf8'));
    await pool.query(readFileSync(new URL('../migrations/008_event_changes.sql', import.meta.url), 'utf8'));
    await pool.query(readFileSync(new URL('../migrations/009_event_update_notices.sql', import.meta.url), 'utf8'));
    repository = new EventRepository(pool);
  });
  afterAll(async () => {
    if (!pool) return;
    try { await pool.query('DROP SCHEMA ' + schema + ' CASCADE'); } finally { await pool.end(); }
  });

  async function poll(groupId: string, result?: 'winner' | 'tie' | 'no_votes') {
    const id = randomUUID();
    const winner = result === 'winner' ? randomUUID() : null;
    await pool.query(
      `INSERT INTO group_polls(id,group_id,creator_id,question,closes_at,closed_at,
         final_result,winner_option_id,tied_option_ids,final_options)
       VALUES($1,$2,$3,'Where?',now(),$4,$5,$6,$7,$8)`,
      [id, groupId, user(), result ? new Date() : null, result ?? null, winner,
        result ? JSON.stringify([]) : null, result ? JSON.stringify([]) : null],
    );
    return id;
  }

  it('lists only ids and choices for the requested circle event', async () => {
    const groupId = group();
    const organizer = user();
    const attendee = user();
    const event = await repository.create(groupId, organizer, randomUUID(), input);
    await repository.rsvp(groupId, event.id, attendee, 'yes');
    await repository.rsvp(groupId, event.id, organizer, 'maybe');

    expect(await repository.rsvps(groupId, event.id)).toEqual([
      { userId: attendee, choice: 'yes' }, { userId: organizer, choice: 'maybe' },
    ].sort((left, right) => left.userId.localeCompare(right.userId)));
    await expect(repository.rsvps(group(), event.id)).rejects.toThrow('not_found');
    await expect(repository.rsvps(groupId, randomUUID())).rejects.toThrow('not_found');
  });

  it('links only a closed winner and replays normalized sources with ordinary defaults unchanged', async () => {
    const groupId = group();
    const organizer = user();
    const sourcePollId = await poll(groupId, 'winner');
    const base: EventInput = { title: input.title, startsAt: input.startsAt, timeZone: input.timeZone, place: input.place };
    const key = randomUUID();
    const created = await repository.create(groupId, organizer, key, { ...base, sourcePollId: sourcePollId.toUpperCase() });
    expect(created.details).toMatchObject({ sourcePollId, reminderMinutes: [60] });
    expect(await repository.create(groupId, organizer, key, { ...base, sourcePollId })).toEqual(created);
    const scheduled = await pool.query<{ reminder_minutes: number; due_at: Date }>(
      'SELECT reminder_minutes,due_at FROM event_reminder_schedule WHERE event_id=$1', [created.id],
    );
    expect(scheduled.rows).toHaveLength(1);
    expect(scheduled.rows[0].reminder_minutes).toBe(60);
    expect(new Date(scheduled.rows[0].due_at).getTime()).toBe(Date.parse(created.details.startsAt) - 3600000);
    expect(await repository.get(groupId, created.id)).toEqual(created);
    expect((await repository.list(groupId, 10)).items).toEqual([created]);
    expect((await repository.rsvp(groupId, created.id, user(), 'yes')).details.sourcePollId).toBe(sourcePollId);
    await expect(repository.create(groupId, organizer, key, { ...base, sourcePollId, reminderMinutes: [] })).rejects.toThrow('conflict');
    const ordinary = await repository.create(groupId, organizer, randomUUID(), base);
    expect(ordinary.details.reminderMinutes).toEqual([]);
    expect(ordinary.details).not.toHaveProperty('sourcePollId');
    const another = await poll(groupId, 'winner');
    const none = await repository.create(groupId, organizer, randomUUID(), { ...base, sourcePollId: another, reminderMinutes: [] });
    expect(none.details.reminderMinutes).toEqual([]);
    expect((await pool.query('SELECT 1 FROM event_reminder_schedule WHERE event_id=$1', [none.id])).rowCount).toBe(0);
  });

  it('rejects open, tied, no-vote, missing and foreign polls', async () => {
    const groupId = group();
    for (const result of [undefined, 'tie', 'no_votes'] as const) {
      const sourcePollId = await poll(groupId, result);
      await expect(repository.create(groupId, user(), randomUUID(), { ...input, sourcePollId })).rejects.toThrow('poll_winner_required');
    }
    const foreign = await poll(group(), 'winner');
    for (const sourcePollId of [foreign, randomUUID()]) {
      await expect(repository.create(groupId, user(), randomUUID(), { ...input, sourcePollId })).rejects.toThrow('poll_not_found');
    }
  });

  it('serializes different members and keys to one event per poll', async () => {
    const groupId = group();
    const sourcePollId = await poll(groupId, 'winner');
    const results = await Promise.allSettled(Array.from({ length: 8 }, () =>
      repository.create(groupId, user(), randomUUID(), { ...input, sourcePollId })));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    for (const result of results) if (result.status === 'rejected') expect(result.reason.message).toBe('poll_event_exists');
    expect((await pool.query('SELECT count(*)::int AS n FROM events WHERE source_poll_id=$1', [sourcePollId])).rows[0].n).toBe(1);
    await expect(pool.query('UPDATE events SET source_poll_id=$1 WHERE group_id=$2', [randomUUID(), groupId])).rejects.toThrow();
    await expect(pool.query(
      'INSERT INTO events(group_id,organizer_id,title,starts_at,time_zone,place,source_poll_id) VALUES($1,$2,$3,now(),$4,$5,$6)',
      [groupId, user(), 'Duplicate', 'UTC', 'Park', sourcePollId],
    )).rejects.toThrow();
  });

  it('rolls back the event when receipt insertion fails', async () => {
    const groupId = group();
    const sourcePollId = await poll(groupId, 'winner');
    const organizer = user();
    await pool.query(`CREATE FUNCTION fail_receipt() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'test receipt failure'; END $$`);
    await pool.query('CREATE TRIGGER fail_receipt BEFORE INSERT ON event_idempotency FOR EACH ROW EXECUTE FUNCTION fail_receipt()');
    try {
      await expect(repository.create(groupId, organizer, randomUUID(), { ...input, sourcePollId })).rejects.toThrow();
      expect((await pool.query('SELECT count(*)::int AS n FROM events WHERE source_poll_id=$1', [sourcePollId])).rows[0].n).toBe(0);
      expect((await pool.query('SELECT 1 FROM event_reminder_schedule WHERE group_id=$1', [groupId])).rowCount).toBe(0);
    } finally {
      await pool.query('DROP TRIGGER fail_receipt ON event_idempotency');
      await pool.query('DROP FUNCTION fail_receipt()');
    }
    await expect(repository.create(groupId, organizer, randomUUID(), { ...input, sourcePollId })).resolves.toBeTruthy();
  });

  it('creates idempotently, persists UTC, and rejects key reuse with different payload', async () => {
    const groupId = group(); const userId = user(); const key = randomUUID();
    const [first, retry] = await Promise.all([
      repository.create(groupId, userId, key, input), repository.create(groupId, userId, key, input),
    ]);
    expect(first).toEqual(retry);
    await expect(repository.create(group(), userId, key, input)).rejects.toThrow('conflict');
    const reader = new pg.Client({ connectionString: process.env.EVENTS_TEST_URL, options: '-c search_path=' + schema });
    await reader.connect();
    try {
      const saved = await reader.query('SELECT title FROM events WHERE id=$1', [first.id]);
      expect(saved.rows).toEqual([{ title: input.title }]);
    } finally { await reader.end(); }
    expect(first.details.startsAt).toBe('2027-01-16T06:30:00.000Z');
    await expect(repository.create(groupId, userId, key, { ...input, title: 'Different' })).rejects.toThrow('conflict');
  });

  it('stores each reminder offset as a durable UTC due time, including zero', async () => {
    const event = await repository.create(group(), user(), randomUUID(), {
      ...input, reminderMinutes: [60, 0, 60],
    });
    const rows = await pool.query<{ reminder_minutes: number; due_at: Date; occurrence_id: string }>(
      'SELECT reminder_minutes,due_at,occurrence_id FROM event_reminder_schedule WHERE event_id=$1 ORDER BY reminder_minutes DESC',
      [event.id],
    );
    expect(rows.rows.map(row => [row.reminder_minutes, row.due_at.toISOString()])).toEqual([
      [60, '2027-01-16T05:30:00.000Z'], [0, '2027-01-16T06:30:00.000Z'],
    ]);
    expect(new Set(rows.rows.map(row => row.occurrence_id)).size).toBe(2);
  });

  it('distinguishes fractional starts in retries and page cursors', async () => {
    const id = group();
    const organizer = user();
    const key = randomUUID();
    const early = { ...input, startsAt: '2027-01-16T12:00:00.0001+05:30' };
    const late = { ...input, startsAt: '2027-01-16T12:00:00.0009+05:30' };
    const first = await repository.create(id, organizer, key, early);
    expect(first.details.startsAt).toBe('2027-01-16T06:30:00.0001Z');
    await expect(repository.create(id, organizer, key, late)).rejects.toThrow('conflict');
    const second = await repository.create(id, organizer, randomUUID(), late);
    const page = await repository.list(id, 1);
    expect(page.items).toEqual([first]);
    expect((await repository.list(id, 1, page.nextCursor)).items).toEqual([second]);
  });

  it('paginates by stable cursor and rejects malformed cursors', async () => {
    const groupId = group(); const userId = user();
    const first = await repository.create(groupId, userId, randomUUID(), input);
    const second = await repository.create(groupId, userId, randomUUID(), { ...input, title: 'Later', startsAt: '2027-01-17T12:00:00Z' });
    const page = await repository.list(groupId, 1);
    expect(page.items).toEqual([first]);
    expect(page.nextCursor).toBeTruthy();
    expect((await repository.list(groupId, 1, page.nextCursor)).items).toEqual([second]);
    await expect(repository.list(groupId, 5, 'bad')).rejects.toThrow('invalid_cursor');
  });

  it('serializes competing RSVP updates into one answer per user and accurate counts', async () => {
    const groupId = group(); const organizer = user(); const attendee = user();
    const event = await repository.create(groupId, organizer, randomUUID(), input);
    await Promise.all([
      repository.rsvp(groupId, event.id, attendee, 'yes'),
      repository.rsvp(groupId, event.id, attendee, 'maybe'),
    ]);
    const current = await repository.get(groupId, event.id);
    expect(current.rsvpCounts.yes + current.rsvpCounts.maybe).toBe(1);
    expect(current.rsvpCounts.no).toBe(0);
    expect(await repository.rsvp(groupId, event.id, attendee, 'no')).toMatchObject({
      rsvpCounts: { yes: 0, no: 1, maybe: 0 },
    });
  });

  it('scopes reads and RSVP writes to the group', async () => {
    const groupId = group(); const otherGroup = group(); const organizer = user(); const attendee = user();
    const event = await repository.create(groupId, organizer, randomUUID(), input);
    await expect(repository.get(otherGroup, event.id)).rejects.toThrow('not_found');
    await expect(repository.rsvp(otherGroup, event.id, attendee, 'yes')).rejects.toThrow('not_found');
  });

  it('accepts notify durably once, replays the same key, and rejects changed payloads', async () => {
    const groupId = group(); const organizer = user(); const key = randomUUID();
    const event = await repository.create(groupId, organizer, randomUUID(), input);
    const [first, retry] = await Promise.all([
      repository.announce(groupId, event.id, organizer, key, 'IN'),
      repository.announce(groupId, event.id, organizer, key, 'IN'),
    ]);
    expect(first).toEqual({ action: 'notify' });
    expect(retry).toEqual(first);
    await expect(repository.announce(group(), event.id, organizer, randomUUID(), 'IN')).rejects.toThrow('not_found');
    await expect(repository.announce(group(), event.id, organizer, key, 'IN')).rejects.toThrow('conflict');
    await expect(repository.announce(groupId, event.id, organizer, randomUUID(), 'IN')).resolves.toEqual(first);
    const rows = await pool.query<{ payload: { type: string; data: Record<string, string> } }>(
      'SELECT payload FROM event_announce_outbox WHERE payload->>\'data\' IS NOT NULL',
    );
    const matching = rows.rows.filter(row => row.payload.data.eventId === event.id);
    expect(matching).toHaveLength(2);
    expect(matching[0].payload).toMatchObject({
      type: 'event.announce_requested', version: 1, source: 'events', subject: organizer,
      data: { groupId, eventId: event.id },
    });
    expect(matching[0].payload.data.occurrenceId).toBeTruthy();
  });

  it('checks the persistent enabled gate and applies the group limit after replay', async () => {
    const groupId = group(); const organizer = user(); const event = await repository.create(groupId, organizer, randomUUID(), input);
    await pool.query('UPDATE events_policy SET settings=$1 WHERE scope=\'global\'', [{ enabled: false }]);
    await expect(repository.announce(groupId, event.id, organizer, randomUUID(), 'IN')).rejects.toThrow('policy_disabled');
    await pool.query('UPDATE events_policy SET settings=$1 WHERE scope=\'global\'', [{ enabled: true }]);
    const acceptedKey = randomUUID();
    for (let index = 0; index < 5; index++) {
      await repository.announce(groupId, event.id, organizer, index === 0 ? acceptedKey : randomUUID(), 'IN');
    }
    await expect(repository.announce(groupId, event.id, organizer, acceptedKey, 'IN')).resolves.toEqual({ action: 'notify' });
    await expect(repository.announce(groupId, event.id, organizer, randomUUID(), 'IN')).rejects.toThrow('rate_limited');
  });

  it('shares five slots across senders, events and pools, with durable replay and independent groups', async () => {
    const groupId = group();
    const other = group();
    const owner = user();
    const first = await repository.create(groupId, owner, randomUUID(), input);
    const second = await repository.create(groupId, owner, randomUUID(), { ...input, title: 'Second' });
    const elsewhere = await repository.create(other, owner, randomUUID(), input);
    const replayKey = randomUUID();
    await repository.announce(groupId, first.id, owner, replayKey, 'IN');
    const peer = new pg.Pool({ connectionString: process.env.EVENTS_TEST_URL, options: '-c search_path=' + schema });
    try {
      const another = new EventRepository(peer);
      const results = await Promise.allSettled(Array.from({ length: 10 }, (_, index) =>
        (index % 2 ? another : repository).announce(
          groupId, index % 2 ? second.id : first.id, user(), randomUUID(), 'IN',
        )));
      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(4);
      for (const result of results) {
        if (result.status === 'rejected') expect(result.reason.message).toBe('rate_limited');
      }
    } finally { await peer.end(); }

    const restarted = new EventRepository(pool);
    const rows = await pool.query(
      `UPDATE event_announce_outbox SET published_at=now() WHERE payload->'data'->>'groupId'=$1 RETURNING id`,
      [groupId],
    );
    expect(rows.rowCount).toBe(5);
    await expect(restarted.announce(groupId, first.id, owner, replayKey, 'IN')).resolves.toEqual({ action: 'notify' });
    await expect(restarted.announce(groupId, second.id, owner, randomUUID(), 'IN')).rejects.toThrow('rate_limited');
    await expect(restarted.announce(other, elsewhere.id, owner, randomUUID(), 'IN')).resolves.toEqual({ action: 'notify' });
    // Age exactly one accepted request without sleeping through the rolling window.
    await pool.query("UPDATE event_announce_outbox SET created_at=now()-interval '61 seconds' WHERE id=$1", [rows.rows[0].id]);
    await expect(restarted.announce(groupId, first.id, owner, randomUUID(), 'IN')).resolves.toEqual({ action: 'notify' });
    await expect(restarted.announce(groupId, second.id, user(), randomUUID(), 'IN')).rejects.toThrow('rate_limited');
  });

  it('uses organization over region over global for the enabled policy', async () => {
    const groupId = group(); const organizer = user(); const event = await repository.create(groupId, organizer, randomUUID(), input);
    await pool.query('INSERT INTO events_policy(scope,revision,settings) VALUES($1,2,$2)', ['region:IN', { enabled: false }]);
    await expect(repository.announce(groupId, event.id, organizer, randomUUID(), 'IN')).rejects.toThrow('policy_disabled');
    await pool.query('INSERT INTO events_policy(scope,revision,settings) VALUES($1,3,$2)', ['organization:org-a', { enabled: true }]);
    await expect(repository.announce(groupId, event.id, organizer, randomUUID(), 'IN', 'ORG-A')).resolves.toEqual({ action: 'notify' });
  });

  it('retries a failed outbox callback and publishes the stored body on the next tick', async () => {
    await pool.query('UPDATE event_announce_outbox SET published_at=now() WHERE published_at IS NULL');
    const groupId = group(); const organizer = user(); const event = await repository.create(groupId, organizer, randomUUID(), input);
    await repository.announce(groupId, event.id, organizer, randomUUID(), 'US');
    const outbox = new EventAnnouncementOutbox(pool);
    const first = await outbox.tick(async () => { throw new Error('offline'); });
    expect(first).toBe(1);
    await pool.query('UPDATE event_announce_outbox SET next_attempt_at=now() WHERE published_at IS NULL');
    const bodies: string[] = [];
    expect(await outbox.tick(async body => { bodies.push(body); })).toBe(1);
    expect(JSON.parse(bodies[0])).toMatchObject({ type: 'event.announce_requested', data: { eventId: event.id } });
  });

  it('moves reminders once under concurrent schedulers and publishes stable envelope occurrences', async () => {
    const groupId = group();
    const event = await repository.create(groupId, user(), randomUUID(), {
      ...input, startsAt: '2027-01-15T12:00:00+05:30', reminderMinutes: [60, 0],
    });
    const dueAt = new Date('2027-01-15T05:30:00.000Z');
    const outbox = new EventAnnouncementOutbox(pool);
    expect(await outbox.scheduleReminders(new Date(dueAt.getTime() - 1))).toBe(0);
    const scheduled = await Promise.all([outbox.scheduleReminders(dueAt), outbox.scheduleReminders(dueAt)]);
    expect(scheduled.reduce((sum, count) => sum + count, 0)).toBe(1);
    expect(await outbox.scheduleReminders(dueAt)).toBe(0);
    const restarted = new EventAnnouncementOutbox(pool);
    expect(await restarted.scheduleReminders(new Date('2027-01-15T06:29:59.999Z'))).toBe(0);
    expect(await restarted.scheduleReminders(new Date('2027-01-15T06:31:00Z'))).toBe(1);
    const rows = await pool.query<{
      id: string;
      payload: { id: string; type: string; subject: string; occurredAt: string; data: Record<string, string> };
    }>(
      `SELECT id,payload FROM event_announce_outbox WHERE payload->>'type'='event.reminder_due'
       AND payload->'data'->>'eventId'=$1`, [event.id],
    );
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows[0].payload).toMatchObject({
      type: 'event.reminder_due', subject: groupId,
      data: { eventId: event.id },
    });
    expect(rows.rows.every(row => row.payload.id === row.id && row.payload.data.occurrenceId)).toBe(true);
    expect(new Set(rows.rows.map(row => row.payload.data.occurrenceId)).size).toBe(2);
    expect(await outbox.tick(async () => { throw new Error('simulated publish failure'); })).toBe(2);
    await pool.query("UPDATE event_announce_outbox SET next_attempt_at=now() WHERE payload->>'type'='event.reminder_due'");
    const retried: string[] = [];
    const publish = async (body: string) => { retried.push(body); };
    await Promise.all([restarted.tick(publish), outbox.tick(publish)]);
    expect(retried.map(body => JSON.parse(body).data.occurrenceId).sort()).toEqual(
      rows.rows.map(row => row.payload.data.occurrenceId).sort(),
    );
  });

  it('coalesces overdue offsets per event across competing restarts and preserves future work', async () => {
    const ids = await Promise.all([group(), group()].map(groupId => repository.create(
      groupId, user(), randomUUID(), {
        ...input, startsAt: '2027-01-15T10:00:00Z', reminderMinutes: [60, 30, 15, 15, 1, 0],
      },
    )));
    const first = new EventAnnouncementOutbox(pool);
    const second = new EventAnnouncementOutbox(pool);
    const recovery = new Date('2027-01-15T09:50:00Z');
    const counts = await Promise.all([first.scheduleReminders(recovery), second.scheduleReminders(recovery)]);
    expect(counts[0] + counts[1]).toBe(2);
    expect(await new EventAnnouncementOutbox(pool).scheduleReminders(recovery)).toBe(0);
    const rows = await pool.query(
      `SELECT payload FROM event_announce_outbox WHERE payload->'data'->>'eventId'=ANY($1::text[])`,
      [ids.map(event => event.id)],
    );
    expect(rows.rows).toHaveLength(2);
    expect(new Set(rows.rows.map(row => row.payload.data.eventId))).toEqual(new Set(ids.map(event => event.id)));
    for (const { payload } of rows.rows) {
      expect(payload.occurredAt).toBe('2027-01-15T09:45:00.000Z');
      expect(await first.canDeliverReminder(payload.data, recovery)).toBe(true);
      expect(await first.canDeliverReminder(payload.data, new Date('2027-01-15T10:00:00Z'))).toBe(false);
    }
    expect(await first.scheduleReminders(new Date('2027-01-15T09:59:00Z'))).toBe(2);
    const afterStart = new EventAnnouncementOutbox(pool);
    expect(await afterStart.scheduleReminders(new Date('2027-01-15T10:00:00.001Z'))).toBe(0);
    expect(await afterStart.scheduleReminders(new Date('2027-01-15T10:01:00Z'))).toBe(0);
  });

  it('expires missed starts and rechecks queued retries while preserving live at-start delivery', async () => {
    const create = (startsAt: string) => repository.create(group(), user(), randomUUID(), {
      ...input, startsAt, reminderMinutes: [60, 15, 0],
    });
    const missed = await create('2027-01-15T11:00:00Z');
    const live = await create('2027-01-15T12:00:00Z');
    const worker = new EventAnnouncementOutbox(pool);
    expect(await worker.scheduleReminders(new Date('2027-01-15T11:01:00Z'))).toBe(1);
    const restarted = new EventAnnouncementOutbox(pool);
    const recovery = new Date('2027-01-15T11:55:00Z');
    expect(await restarted.scheduleReminders(recovery)).toBe(1);
    const crossing = new Date('2027-01-15T12:00:00.250Z');
    expect(await restarted.scheduleReminders(crossing)).toBe(1);
    const { rows } = await pool.query(
      `SELECT payload FROM event_announce_outbox WHERE payload->'data'->>'eventId'=ANY($1::text[])
       ORDER BY payload->>'occurredAt'`, [[missed.id, live.id]],
    );
    expect(rows.map(row => row.payload.data.eventId)).toEqual([live.id, live.id, live.id]);
    const [old, latest, atStart] = rows.map(row => row.payload.data);
    expect(await worker.canDeliverReminder(old, new Date('2027-01-15T11:44:59Z'))).toBe(true);
    expect(await worker.canDeliverReminder(old, recovery)).toBe(false);
    expect(await restarted.canDeliverReminder(old, recovery)).toBe(false);
    expect(await restarted.canDeliverReminder(latest, recovery)).toBe(true);
    expect(await restarted.canDeliverReminder(atStart, crossing)).toBe(true);
    const late = new EventAnnouncementOutbox(pool);
    expect(await late.scheduleReminders(crossing)).toBe(0);
    expect(await late.canDeliverReminder(atStart, crossing)).toBe(false);
    expect(await late.canDeliverReminder(latest, crossing)).toBe(false);
  });
});
