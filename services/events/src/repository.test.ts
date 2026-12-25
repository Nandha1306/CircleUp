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
    await pool.query(readFileSync(new URL('../migrations/003_announce.sql', import.meta.url), 'utf8'));
    await pool.query(readFileSync(new URL('../migrations/004_announcement_group_rate.sql', import.meta.url), 'utf8'));
    repository = new EventRepository(pool);
  });
  afterAll(async () => {
    if (!pool) return;
    try { await pool.query('DROP SCHEMA ' + schema + ' CASCADE'); } finally { await pool.end(); }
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
});
