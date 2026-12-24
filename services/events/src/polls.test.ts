import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PollRepository, validPollTime } from './polls.js';
import { ProducerOutbox } from '../../../packages/events/producer.js';
import { validateEventEnvelope } from '../../../packages/events/contract.js';

describe.skipIf(process.env.EVENTS_DB_TEST !== '1')('polls PostgreSQL transactions', () => {
  const schema = 'cu074_' + randomUUID().replaceAll('-', '');
  const group = randomUUID();
  const creator = randomUUID();
  const input = { question: 'Where?', options: ['Park', 'Cafe'], closesAt: '2099-01-01T00:00:00.000Z' };
  let pool: pg.Pool;
  let repo: PollRepository;
  beforeAll(async () => {
    if (!process.env.EVENTS_TEST_URL) throw Error('EVENTS_TEST_URL required');
    pool = new pg.Pool({ connectionString: process.env.EVENTS_TEST_URL, options: '-c search_path=' + schema });
    await pool.query('CREATE SCHEMA ' + schema);
    await pool.query(readFileSync(new URL('../migrations/001_events.sql', import.meta.url), 'utf8'));
    await pool.query(readFileSync(new URL('../migrations/002_polls.sql', import.meta.url), 'utf8'));
    repo = new PollRepository(pool);
  });
  afterAll(async () => {
    if (!pool) return;
    try { await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); } finally { await pool.end(); }
  });

  it('serializes creates and replays the original response, including after expiry', async () => {
    const key = randomUUID();
    const [first, retry] = await Promise.all([
      repo.create(group, creator, key, input), repo.create(group, creator, key, input),
    ]);
    expect(retry).toEqual(first);
    expect(first.options.map(option => option.label)).toEqual(input.options);
    expect((await pool.query('SELECT creator_id FROM group_polls WHERE id=$1', [first.id])).rows[0].creator_id).toBe(creator);
    await expect(repo.create(group, creator, key, { ...input, question: 'Different' })).rejects.toThrow('poll_conflict');
    await expect(repo.create(randomUUID(), creator, key, input)).rejects.toThrow('poll_conflict');
    await pool.query("UPDATE group_polls SET closes_at=clock_timestamp()-interval '1 second' WHERE id=$1", [first.id]);
    expect((await repo.get(group, first.id, creator)).state).toBe('expired');
    expect(await repo.create(group, creator, key, input)).toEqual(first);
    await expect(repo.create(group, creator, randomUUID(), { ...input, closesAt: '2000-01-01T00:00:00.000Z' }))
      .rejects.toThrow('invalid_input');
  });

  it('replaces one vote concurrently, scopes choices and returns only the caller choice', async () => {
    const poll = await repo.create(group, creator, randomUUID(), input);
    const other = await repo.create(group, creator, randomUUID(), input);
    const voter = randomUUID();
    const second = randomUUID();
    const keys = [randomUUID(), randomUUID()];
    await Promise.all([
      repo.vote(group, poll.id, voter, keys[0], poll.options[0].id),
      repo.vote(group, poll.id, voter, keys[1], poll.options[1].id),
      repo.vote(group, poll.id, second, randomUUID(), poll.options[0].id),
    ]);
    const current = await repo.get(group, poll.id, voter);
    expect(current.totalVotes).toBe(2);
    expect(current.options.reduce((sum, option) => sum + option.votes, 0)).toBe(2);
    expect(poll.options.map(option => option.id)).toContain(current.myOptionId);
    expect((await repo.get(group, poll.id, randomUUID())).myOptionId).toBeNull();
    expect(JSON.stringify(current)).not.toContain(second);
    await expect(repo.get(randomUUID(), poll.id, voter)).rejects.toThrow('poll_not_found');
    await expect(repo.vote(randomUUID(), poll.id, voter, randomUUID(), poll.options[0].id)).rejects.toThrow('poll_not_found');
    await expect(repo.vote(group, poll.id, voter, randomUUID(), other.options[0].id)).rejects.toThrow('poll_option_not_found');
    const next = await repo.vote(group, poll.id, voter, randomUUID(), poll.options[0].id);
    const latest = await repo.vote(group, poll.id, voter, randomUUID(), poll.options[1].id);
    const replay = await repo.vote(group, poll.id, voter, keys[0], poll.options[0].id);
    expect(replay.myOptionId).toBe(poll.options[0].id);
    expect((await repo.get(group, poll.id, voter)).myOptionId).toBe(latest.myOptionId);
    expect(next.totalVotes).toBe(2);
    await expect(repo.vote(group, poll.id, voter, keys[0], poll.options[1].id)).rejects.toThrow('poll_conflict');
    await pool.query("UPDATE group_polls SET closes_at=clock_timestamp()-interval '1 second' WHERE id=$1", [poll.id]);
    await expect(repo.vote(group, poll.id, voter, randomUUID(), poll.options[0].id)).rejects.toThrow('poll_expired');
    expect(await repo.vote(group, poll.id, voter, keys[0], poll.options[0].id)).toEqual(replay);
  });

  it('checks the deadline after a blocked row lock, using the database clock', async () => {
    const poll = await repo.create(group, creator, randomUUID(), input);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("UPDATE group_polls SET closes_at=clock_timestamp()+interval '200 milliseconds' WHERE id=$1", [poll.id]);
      const vote = repo.vote(group, poll.id, randomUUID(), randomUUID(), poll.options[0].id);
      const assertion = expect(vote).rejects.toThrow('poll_expired');
      await client.query('SELECT pg_sleep(0.3)');
      await client.query('COMMIT');
      await assertion;
    } finally { await client.query('ROLLBACK'); client.release(); }
  });

  it('paginates with microsecond precision and rejects foreign or malformed cursors', async () => {
    const pageGroup = randomUUID();
    const one = await repo.create(pageGroup, creator, randomUUID(), input);
    const two = await repo.create(pageGroup, creator, randomUUID(), input);
    await pool.query("UPDATE group_polls SET created_at='2027-01-01T00:00:00.123001Z' WHERE id=$1", [one.id]);
    await pool.query("UPDATE group_polls SET created_at='2027-01-01T00:00:00.123002Z' WHERE id=$1", [two.id]);
    const first = await repo.list(pageGroup, creator, 1);
    expect(first.items[0].id).toBe(one.id);
    expect(first.nextCursor).toBeTruthy();
    expect((await repo.list(pageGroup, creator, 1, first.nextCursor)).items[0].id).toBe(two.id);
    await expect(repo.list(group, creator, 1, first.nextCursor)).rejects.toThrow('invalid_cursor');
    await expect(repo.list(pageGroup, creator, 1, first.nextCursor + '=')).rejects.toThrow('invalid_cursor');
    await expect(repo.list(pageGroup, creator, 1, 'e30')).rejects.toThrow('invalid_cursor');
    expect(validPollTime('2027-02-30T00:00:00.000Z')).toBe(false);
  });

  it('rolls back votes and receipts if outbox insertion fails', async () => {
    const poll = await repo.create(group, creator, randomUUID(), input);
    const voter = randomUUID();
    const key = randomUUID();
    await pool.query('ALTER TABLE event_event_outbox ADD CONSTRAINT reject_test CHECK (false) NOT VALID');
    try {
      await expect(repo.vote(group, poll.id, voter, key, poll.options[0].id)).rejects.toThrow();
      expect((await repo.get(group, poll.id, voter)).totalVotes).toBe(0);
    } finally { await pool.query('ALTER TABLE event_event_outbox DROP CONSTRAINT reject_test'); }
    expect((await repo.vote(group, poll.id, voter, key, poll.options[0].id)).totalVotes).toBe(1);
  });

  it('validates outbox envelopes and retries publication without changing event IDs', async () => {
    const poll = await repo.create(group, creator, randomUUID(), input);
    const rows = await pool.query('SELECT id,payload FROM event_event_outbox WHERE payload->>\'subject\'=$1', [poll.id]);
    expect(rows.rows).toHaveLength(1);
    validateEventEnvelope(rows.rows[0].payload);
    expect(rows.rows[0].payload.data).toEqual({ groupId: group, pollId: poll.id });
    // Isolate this test's unpublished event from previous tests in the same schema.
    await pool.query('UPDATE event_event_outbox SET published_at=now() WHERE id<>$1', [rows.rows[0].id]);
    const publisher = new ProducerOutbox(pool, 'events');
    await publisher.ready();
    let sent = '';
    await publisher.tick(async body => { sent = body; throw Error('synthetic outage'); });
    expect(JSON.parse(sent).id).toBe(rows.rows[0].id);
    expect((await pool.query('SELECT published_at,attempts FROM event_event_outbox WHERE id=$1', [rows.rows[0].id])).rows[0])
      .toMatchObject({ published_at: null, attempts: 1 });
    await pool.query('UPDATE event_event_outbox SET next_attempt_at=now() WHERE id=$1', [rows.rows[0].id]);
    await publisher.tick(async body => { expect(body).toBe(sent); });
    expect((await pool.query('SELECT published_at FROM event_event_outbox WHERE id=$1', [rows.rows[0].id])).rows[0].published_at).toBeTruthy();
  });
});
