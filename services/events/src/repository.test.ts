import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { readFileSync } from 'node:fs';
import { EventRepository, type EventInput } from './repository.js';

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
});
