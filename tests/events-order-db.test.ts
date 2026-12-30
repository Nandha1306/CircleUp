import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { EventRepository } from '../services/events/src/repository.js';
import { PollRepository } from '../services/events/src/polls.js';

describe.skipIf(process.env.EVENTS_DB_TEST !== '1')('Events and Polls newest-first pagination', () => {
  const schema = 'events_order_' + randomUUID().replaceAll('-', '');
  const groupId = randomUUID();
  const userId = randomUUID();
  let pool: pg.Pool;
  let events: EventRepository;
  let polls: PollRepository;

  beforeAll(async () => {
    if (!process.env.EVENTS_TEST_URL) throw new Error('EVENTS_TEST_URL is required when EVENTS_DB_TEST=1');
    pool = new pg.Pool({ connectionString: process.env.EVENTS_TEST_URL, options: '-c search_path=' + schema });
    await pool.query('CREATE SCHEMA ' + schema);
    for (const file of readdirSync('services/events/migrations').filter(name => name.endsWith('.sql')).sort()) {
      await pool.query(readFileSync('services/events/migrations/' + file, 'utf8'));
    }
    events = new EventRepository(pool);
    polls = new PollRepository(pool);
  });

  afterAll(async () => {
    if (!pool) return;
    try { await pool.query('DROP SCHEMA ' + schema + ' CASCADE'); } finally { await pool.end(); }
  });

  async function seedEvents(period: 'upcoming' | 'past') {
    const ids = Array.from({ length: 31 }, () => randomUUID());
    const baseResult = await pool.query<{ starts_at: Date }>(
      `SELECT date_trunc('second',statement_timestamp()) ${period === 'upcoming' ? '+' : '-'} interval '1 hour' AS starts_at`,
    );
    const base = baseResult.rows[0].starts_at;
    for (const [index, id] of ids.entries()) {
      const offset = index === 7 ? 6 : index === 8 ? 6 : index;
      await pool.query(
        `INSERT INTO events(id,group_id,organizer_id,title,starts_at,time_zone,place)
         VALUES($1,$2,$3,$4,$5::timestamptz+($6::int*interval '1 microsecond'),'UTC','Park')`,
        [id, groupId, userId, period + '-' + index, base, offset],
      );
    }
    return ids;
  }

  async function collectEvents(period: 'upcoming' | 'past') {
    let cursor: string | undefined;
    const ids: string[] = [];
    for (let page = 0; page < 10; page++) {
      const result = await events.list(groupId, 7, cursor, period);
      ids.push(...result.items.map(item => item.id));
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    return ids;
  }

  it('defaults to upcoming; past is newest-first, and both periods page all rows without duplicates', async () => {
    const pastIds = await seedEvents('past');
    const upcomingIds = await seedEvents('upcoming');
    const defaultPage = await events.list(groupId, 100);
    expect(defaultPage.items).toHaveLength(31);
    expect(defaultPage.items.every(item => Date.parse(item.details.startsAt) > Date.now())).toBe(true);

    const expectedUpcoming = (await pool.query<{ id: string }>(
      'SELECT id FROM events WHERE group_id=$1 AND starts_at>=statement_timestamp() ORDER BY starts_at,id', [groupId],
    )).rows.map(row => row.id);
    const expectedPast = (await pool.query<{ id: string }>(
      'SELECT id FROM events WHERE group_id=$1 AND starts_at<statement_timestamp() ORDER BY starts_at DESC,id DESC', [groupId],
    )).rows.map(row => row.id);

    expect(expectedUpcoming).toHaveLength(upcomingIds.length);
    expect(expectedPast).toHaveLength(pastIds.length);
    const eventTies = await pool.query<{ rows: number; distinct_times: number }>(
      `SELECT count(*)::int AS rows,count(DISTINCT starts_at)::int AS distinct_times
       FROM events WHERE group_id=$1`, [groupId],
    );
    expect(eventTies.rows[0].distinct_times).toBeLessThan(eventTies.rows[0].rows);
    expect(await collectEvents('upcoming')).toEqual(expectedUpcoming);
    expect(await collectEvents('past')).toEqual(expectedPast);
    expect(new Set(await collectEvents('past')).size).toBe(31);
  });

  it('lists newest polls first and continues through equal-time and microsecond cursors', async () => {
    const ids = Array.from({ length: 31 }, () => randomUUID());
    const baseResult = await pool.query<{ created_at: Date }>(
      "SELECT date_trunc('second',statement_timestamp()) AS created_at",
    );
    const base = baseResult.rows[0].created_at;
    for (const [index, id] of ids.entries()) {
      const offset = index === 7 ? 6 : index === 8 ? 6 : index;
      await pool.query(
        `INSERT INTO group_polls(id,group_id,creator_id,question,closes_at,created_at)
         VALUES($1,$2,$3,$4,$5::timestamptz+interval '1 day',$6::timestamptz+($7::int*interval '1 microsecond'))`,
        [id, groupId, userId, 'Poll ' + index, base, base, offset],
      );
    }

    const pollTies = await pool.query<{ rows: number; distinct_times: number }>(
      `SELECT count(*)::int AS rows,count(DISTINCT created_at)::int AS distinct_times
       FROM group_polls WHERE group_id=$1`, [groupId],
    );
    expect(pollTies.rows[0].distinct_times).toBeLessThan(pollTies.rows[0].rows);

    const expected = (await pool.query<{ id: string }>(
      'SELECT id FROM group_polls WHERE group_id=$1 ORDER BY created_at DESC,id DESC', [groupId],
    )).rows.map(row => row.id);
    let cursor: string | undefined;
    const actual: string[] = [];
    for (let page = 0; page < 10; page++) {
      const result = await polls.list(groupId, userId, 7, cursor);
      actual.push(...result.items.map(item => item.id));
      cursor = result.nextCursor;
      if (!cursor) break;
    }

    expect(actual).toEqual(expected);
    expect(new Set(actual).size).toBe(31);
  });
});
