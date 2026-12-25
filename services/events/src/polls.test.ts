import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeDuePolls, closeLocked, lockPoll } from './poll-closing.js';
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
    await pool.query(readFileSync(new URL('../migrations/003_poll_closing.sql', import.meta.url), 'utf8'));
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
  it('freezes winners, ties and no votes without choosing a tied winner', async () => {
    const winner = await repo.create(group, creator, randomUUID(), input);
    const voter = randomUUID();
    await repo.vote(group, winner.id, voter, randomUUID(), winner.options[0].id);
    const key = randomUUID();
    const closed = await repo.close(group, winner.id, creator, 'member', key);
    expect(closed).toMatchObject({
      state: 'closed', result: 'winner', winnerOptionId: winner.options[0].id, tiedOptionIds: [],
    });
    expect(closed.closedAt).toBeTruthy();
    await expect(repo.vote(group, winner.id, voter, randomUUID(), winner.options[1].id))
      .rejects.toThrow('poll_expired');
    await pool.query('DELETE FROM group_poll_votes WHERE poll_id=$1', [winner.id]);
    expect((await repo.get(group, winner.id, voter)).options).toEqual(closed.options);
    expect(await repo.close(group, winner.id, creator, 'member', key)).toEqual(closed);
    expect((await repo.close(group, winner.id, creator, 'member', randomUUID())).result).toBe('winner');
    await expect(repo.close(group, winner.id, randomUUID(), 'member', randomUUID())).rejects.toThrow('denied');
    await expect(repo.close(randomUUID(), winner.id, creator, 'owner', randomUUID())).rejects.toThrow('poll_not_found');
    await expect(repo.close(group, winner.id, creator, 'owner', key + 'x')).resolves.toMatchObject({ result: 'winner' });
    await expect(repo.close(group, winner.id, creator, 'member', key))
      .resolves.toEqual(closed);
    await expect(repo.create(group, creator, key, input)).rejects.toThrow('poll_conflict');
    const events = await pool.query("SELECT payload FROM event_event_outbox WHERE payload->>'type'='poll.closed' AND payload->>'subject'=$1", [winner.id]);
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0].payload.data).toMatchObject({ closedBy: creator, result: 'winner' });

    const tie = await repo.create(group, creator, randomUUID(), input);
    for (const option of tie.options) {
      await repo.vote(group, tie.id, randomUUID(), randomUUID(), option.id);
    }
    const tied = await repo.close(group, tie.id, creator, 'owner', randomUUID());
    expect(tied).toMatchObject({
      result: 'tie', winnerOptionId: null, tiedOptionIds: tie.options.map(option => option.id),
    });
    const empty = await repo.create(group, creator, randomUUID(), input);
    expect(await repo.close(group, empty.id, creator, 'member', randomUUID()))
      .toMatchObject({ result: 'no_votes', winnerOptionId: null, tiedOptionIds: [] });
  });

  it('serializes vote and closure in both lock orders', async () => {
    const first = await repo.create(group, creator, randomUUID(), input);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await lockPoll(client, group, first.id);
      await client.query('INSERT INTO group_poll_votes(poll_id,user_id,option_id) VALUES($1,$2,$3)',
        [first.id, randomUUID(), first.options[0].id]);
      const closing = repo.close(group, first.id, creator, 'member', randomUUID());
      await client.query('COMMIT');
      expect(await closing).toMatchObject({ result: 'winner', totalVotes: 1 });

      const second = await repo.create(group, creator, randomUUID(), input);
      await client.query('BEGIN');
      await lockPoll(client, group, second.id);
      await closeLocked(client, group, second.id, creator);
      const voting = repo.vote(group, second.id, randomUUID(), randomUUID(), second.options[0].id);
      const rejected = expect(voting).rejects.toThrow('poll_expired');
      await client.query('COMMIT');
      await rejected;
      expect((await repo.get(group, second.id, creator)).totalVotes).toBe(0);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('closes due polls once across workers and keeps the migration cutoff across restarts', async () => {
    const legacy = await repo.create(group, creator, randomUUID(), input);
    const boundary = await repo.create(group, creator, randomUUID(), input);
    const cutoff = (await pool.query('SELECT cutoff FROM poll_closure_deployment')).rows[0].cutoff;
    await pool.query("UPDATE group_polls SET closes_at=(SELECT cutoff-interval '1 second' FROM poll_closure_deployment) WHERE id=$1", [legacy.id]);
    await pool.query('UPDATE group_polls SET closes_at=(SELECT cutoff FROM poll_closure_deployment) WHERE id=$1', [boundary.id]);
    await Promise.all([closeDuePolls(pool), closeDuePolls(pool), closeDuePolls(pool)]);
    expect(await closeDuePolls(pool)).toBe(0);
    expect((await pool.query('SELECT cutoff FROM poll_closure_deployment')).rows[0].cutoff).toEqual(cutoff);
    expect((await repo.get(group, legacy.id, creator)).state).toBe('closed');
    expect((await repo.get(group, boundary.id, creator)).state).toBe('closed');
    const events = await pool.query("SELECT payload FROM event_event_outbox WHERE payload->>'type'='poll.closed' AND payload->>'subject'=ANY($1::text[])", [[legacy.id, boundary.id]]);
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0].payload.data).toMatchObject({ pollId: boundary.id, closedBy: null });
  });

  it('rolls back closure if the outbox cannot be written', async () => {
    const poll = await repo.create(group, creator, randomUUID(), input);
    const key = randomUUID();
    await pool.query('ALTER TABLE event_event_outbox ADD CONSTRAINT reject_close_test CHECK (false) NOT VALID');
    try {
      await expect(repo.close(group, poll.id, creator, 'member', key)).rejects.toThrow();
      expect((await repo.get(group, poll.id, creator)).state).toBe('open');
    } finally {
      await pool.query('ALTER TABLE event_event_outbox DROP CONSTRAINT reject_close_test');
    }
    expect((await repo.close(group, poll.id, creator, 'member', key)).state).toBe('closed');
  });

  it('records the actual manual closer even after the deadline', async () => {
    const poll = await repo.create(group, creator, randomUUID(), input);
    await pool.query("UPDATE group_polls SET closes_at=(SELECT cutoff FROM poll_closure_deployment) WHERE id=$1", [poll.id]);
    await repo.close(group, poll.id, creator, 'member', randomUUID());
    const event = await pool.query(
      "SELECT payload FROM event_event_outbox WHERE payload->>'type'='poll.closed' AND payload->>'subject'=$1",
      [poll.id],
    );
    expect(event.rows[0].payload.data.closedBy).toBe(creator);
  });

  it('checks current authority before replaying an owner close receipt', async () => {
    const poll = await repo.create(group, creator, randomUUID(), input);
    const owner = randomUUID();
    const key = randomUUID();
    await repo.close(group, poll.id, owner, 'owner', key);
    await expect(repo.close(group, poll.id, owner, 'member', key)).rejects.toThrow('denied');
    expect((await repo.close(group, poll.id, creator, 'member', randomUUID())).state).toBe('closed');
  });

  it('serializes concurrent manual and automatic closers', async () => {
    const poll = await repo.create(group, creator, randomUUID(), input);
    await pool.query("UPDATE group_polls SET closes_at=(SELECT cutoff FROM poll_closure_deployment) WHERE id=$1", [poll.id]);
    await Promise.all([
      repo.close(group, poll.id, creator, 'member', randomUUID()),
      repo.close(group, poll.id, creator, 'member', randomUUID()),
      closeDuePolls(pool),
    ]);
    const events = await pool.query(
      "SELECT payload FROM event_event_outbox WHERE payload->>'type'='poll.closed' AND payload->>'subject'=$1",
      [poll.id],
    );
    expect(events.rows).toHaveLength(1);
    expect([null, creator]).toContain(events.rows[0].payload.data.closedBy);
  });

});
