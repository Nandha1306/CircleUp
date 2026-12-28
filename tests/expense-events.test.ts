import { randomUUID } from 'node:crypto';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import Ajv from 'ajv/dist/2020.js';
import formats from 'ajv-formats';
import Redis from 'ioredis';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EventStream } from '../packages/events/stream.js';
import { ProducerOutbox } from '../packages/events/producer.js';
import { migrateExpenses } from '../services/expenses/src/migrate.js';
import { createExpense } from '../services/expenses/src/repository.js';
import { createSettlement, confirmSettlement } from '../services/expenses/src/settlements.js';
import { updatePolicy } from '../services/expenses/src/policies.js';

const url = process.env.EXPENSES_TEST_URL ?? process.env.GROUPS_TEST_URL;
const redisUrl = process.env.EXPENSE_EVENTS_VALKEY_URL;
const ajv = new Ajv({ strict: false });
formats(ajv);
const validate = ajv.compile(JSON.parse(readFileSync('docs v2/valkey-events.schema.json', 'utf8')));
const groupId = randomUUID();
const payer = randomUUID();
const debtor = randomUUID();
const execute = promisify(execFile);
const workerArgs = ['--import', 'tsx', 'packages/events/producer-worker.ts'];

it('rejects invalid worker arguments and missing configuration without exposing secrets', async () => {
  for (const args of [[], ['unknown'], ['expenses']]) {
    const env = { ...process.env, EXPENSES_DATABASE_URL: '', EVENTS_VALKEY_URL: 'redis://secret@example.test' };
    const result = await execute(process.execPath, [...workerArgs, ...args], { env, timeout: 20_000 })
      .then(() => ({ code: 0, stderr: '' }), error => ({ code: error.code, stderr: error.stderr as string }));
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('Event producer startup failed');
    expect(result.stderr).not.toContain('secret');
  }
  const env = {
    ...process.env, NODE_ENV: 'production', EVENTS_LOCAL_FIXTURE: '1',
    EXPENSES_DATABASE_URL: 'postgres://secret@localhost/unused', EVENTS_VALKEY_URL: 'redis://secret@127.0.0.1:1',
  };
  const result = await execute(process.execPath, [...workerArgs, 'expenses'], { env, timeout: 20_000 })
    .then(() => ({ code: 0, stderr: '' }), error => ({ code: error.code, stderr: error.stderr as string }));
  expect(result.code).not.toBe(0);
  expect(result.stderr).toContain('Event producer startup failed');
  expect(result.stderr).not.toContain('secret');
}, 90_000);

describe.skipIf(!url || !redisUrl)('expense outbox with PostgreSQL and Valkey', { timeout: 30_000 }, () => {
  const schema = 'expense_events_' + randomUUID().replaceAll('-', '');
  const streamName = 'expenses.events.test.' + randomUUID();
  let admin: pg.Pool;
  let pool: pg.Pool;
  let stream: EventStream;
  let raw: Redis;
  let outbox: ProducerOutbox;

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}`, max: 12 });
    await migrateExpenses(pool);
    stream = new EventStream(redisUrl!, streamName);
    raw = new Redis(redisUrl!, { maxRetriesPerRequest: 0 });
    raw.on('error', () => {});
    await stream.ready();
    outbox = new ProducerOutbox(pool, 'expenses');
    await outbox.ready();
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE expense_parent_decision_receipts,expense_parent_payment_requests,expense_mutation_receipts,expense_payment_reminders,expense_confirmation_receipts,expense_settlements,expense_event_outbox,expense_shares,expenses,expense_ledgers');
    await pool.query('TRUNCATE expense_policy_overrides,expense_policy_audit,expense_policy_receipts');
    await pool.query('UPDATE expense_policy SET enabled=true,revision=1');
    await pool.query("SELECT setval('expense_policy_revision_seq',1,true)");
    await raw.del(streamName);
  });

  afterAll(async () => {
    stream?.close();
    if (raw) {
      try { await raw.del(streamName); } finally { raw.disconnect(); }
    }
    await pool?.end();
    if (admin) {
      try { await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); }
      finally { await admin.end(); }
    }
  });

  async function expense() {
    const input = {
      description: 'Private lunch', payerId: payer, totalMinor: '1000',
      split: { mode: 'equal' as const, userIds: [payer, debtor] },
    };
    return createExpense(pool, {
      groupId, actorId: payer, key: randomUUID(), input, currency: 'USD', requestId: randomUUID(),
      shares: [{ userId: payer, amountMinor: '500' }, { userId: debtor, amountMinor: '500' }],
    });
  }

  async function entries() {
    const rows = await raw.xrange(streamName, '-', '+');
    return rows.map(([id, fields]) => ({ id, body: fields[fields.indexOf('event') + 1] }));
  }

  const publish = (body: string) => stream.publish(body);

  it('delivers a committed policy change through the real broker without exposing private audit data', async () => {
    const key = randomUUID();
    const args = { actorId: payer, key, requestId: 'synthetic-policy-delivery', input: {
      scope: { type: 'global' as const }, expectedVersion: 'v1', values: { enabled: false },
      reason: 'Synthetic private admin reason',
    } };
    await updatePolicy(pool, args);
    await updatePolicy(pool, args);
    expect(await outbox.tick(publish)).toBe(1);
    expect(await outbox.tick(publish)).toBe(0);
    const delivered = await entries();
    expect(delivered).toHaveLength(1);
    const event = JSON.parse(delivered[0].body);
    expect(validate(event)).toBe(true);
    expect(event).toMatchObject({ type: 'policy.changed', source: 'expenses',
      data: { revision: 2, scope: { type: 'global' } } });
    expect(Object.keys(event.data).sort()).toEqual(['policyId', 'revision', 'scope']);
    expect(delivered[0].body).not.toContain(args.input.reason);
    expect(delivered[0].body).not.toContain(payer);
    expect((await pool.query('SELECT published_at FROM expense_event_outbox')).rows[0].published_at).toBeTruthy();
  });

  it('publishes only committed expense creation and settlement confirmation with contract-safe metadata', async () => {
    const created = await expense();
    const pending = await createSettlement(pool, {
      groupId, actorId: debtor, key: randomUUID(), currency: 'USD',
      input: { toUserId: payer, amountMinor: '500' },
    });
    // The expense and the recorded payment each queue a message; screens need both.
    expect((await pool.query('SELECT count(*) FROM expense_event_outbox')).rows[0].count).toBe('2');
    const confirmation = {
      groupId, actorId: payer, settlementId: pending.id, key: randomUUID(), currency: 'USD', requestId: randomUUID(),
    };
    await confirmSettlement(pool, confirmation);
    await confirmSettlement(pool, confirmation);
    expect(await outbox.tick(publish)).toBe(3);
    expect(await outbox.tick(publish)).toBe(0);
    const events = (await entries()).map(entry => JSON.parse(entry.body));
    expect(events.map(event => event.type).sort()).toEqual(['expense.created', 'settlement.confirmed', 'settlement.created']);
    for (const event of events) {
      expect(validate(event)).toBe(true);
      expect(event.subject).toBe(groupId);
      expect(Object.keys(event.data).sort()).toEqual((event.type === 'expense.created'
        ? ['actorId', 'expenseId', 'groupId']
        : event.type === 'settlement.confirmed' ? ['actorId', 'groupId', 'payerId', 'settlementId']
          : ['actorId', 'groupId', 'settlementId']));
      // The debtor records a payment; the person who was paid confirms it.
      expect(event.data.actorId).toBe(event.type === 'settlement.created' ? debtor : payer);
      if (event.type === 'settlement.confirmed') expect(event.data.payerId).toBe(debtor);
      expect(event.data.expenseId ?? event.data.settlementId).toBe(event.type === 'expense.created' ? created.id : pending.id);
      expect(JSON.stringify(event)).not.toContain('Private lunch');
    }
  });

  it('retries a failed broker call with the persisted identity and body', async () => {
    await expense();
    const original = (await pool.query('SELECT payload FROM expense_event_outbox')).rows[0].payload;
    stream.close();
    expect(await outbox.tick(publish)).toBe(1);
    const failed = (await pool.query('SELECT * FROM expense_event_outbox')).rows[0];
    expect(failed.published_at).toBeNull();
    expect(failed.attempts).toBe(1);
    expect(await outbox.tick(publish)).toBe(0);
    await pool.query("UPDATE expense_event_outbox SET next_attempt_at=now()-interval '1 second'");
    await stream.ready();
    expect(await outbox.tick(publish)).toBe(1);
    expect(JSON.parse((await entries())[0].body)).toEqual(original);
  });

  it('claims disjoint batches concurrently, with at most ten rows per tick', async () => {
    for (let i = 0; i < 23; i++) await expense();
    const other = new ProducerOutbox(pool, 'expenses');
    const counts = await Promise.all([outbox.tick(publish), other.tick(publish)]);
    expect(counts).toEqual([10, 10]);
    expect(await outbox.tick(publish)).toBe(3);
    const ids = (await entries()).map(entry => JSON.parse(entry.body).id);
    expect(ids).toHaveLength(23);
    expect(new Set(ids).size).toBe(23);
  });

  it('recovers an expired lease after publish and fences the stale completion', async () => {
    await expense();
    let published!: () => void;
    let release!: () => void;
    const sent = new Promise<void>(resolve => { published = resolve; });
    const resume = new Promise<void>(resolve => { release = resolve; });
    const first = outbox.tick(async body => {
      await publish(body);
      published();
      await resume;
    });
    let finishSecond = () => {};
    let second: Promise<number> | undefined;
    await sent;
    try {
      await pool.query("UPDATE expense_event_outbox SET lease_until=now()-interval '1 second'");
      let secondPublished!: () => void;
      const secondSent = new Promise<void>(resolve => { secondPublished = resolve; });
      const finish = new Promise<void>(resolve => { finishSecond = resolve; });
      second = new ProducerOutbox(pool, 'expenses').tick(async body => {
        await publish(body);
        secondPublished();
        await finish;
      });
      await secondSent;
      release();
      await first;
      const row = (await pool.query('SELECT published_at,lease_token,attempts FROM expense_event_outbox')).rows[0];
      expect(row.published_at).toBeNull();
      expect(row.lease_token).toBeTruthy();
      expect(row.attempts).toBe(2);
      finishSecond();
      await second;
      const bodies = (await entries()).map(entry => entry.body);
      expect(bodies).toHaveLength(2);
      expect(bodies[0]).toBe(bodies[1]);
      expect((await pool.query('SELECT published_at FROM expense_event_outbox')).rows[0].published_at).toBeTruthy();
    } finally {
      release();
      finishSecond();
      await first;
      await second;
    }
  });

  it('runs the expense CLI against its owner schema and resumes after restart', async () => {
    const database = new URL(url!);
    database.searchParams.set('options', `-c search_path=${schema}`);
    const env = { ...process.env, EXPENSES_DATABASE_URL: database.toString(), EVENTS_VALKEY_URL: redisUrl! };
    const streamKey = 'expenses.events';
    const eventIds: string[] = [];
    let child: ChildProcess | undefined;
    async function stop() {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      const current = child;
      await new Promise<void>(resolve => {
        const force = setTimeout(() => current.kill('SIGKILL'), 2000);
        const limit = setTimeout(resolve, 4000);
        current.once('exit', () => { clearTimeout(force); clearTimeout(limit); resolve(); });
        current.kill();
      });
    }
    try {
      for (let iteration = 0; iteration < 2; iteration++) {
        await expense();
        const { rows } = await pool.query('SELECT id FROM expense_event_outbox WHERE published_at IS NULL');
        const eventId = rows[0].id as string;
        eventIds.push(eventId);
        child = spawn(process.execPath, [...workerArgs, 'expenses'], { env, stdio: 'ignore' });
        let published = false;
        for (let i = 0; i < 100; i++) {
          const row = (await pool.query('SELECT published_at FROM expense_event_outbox WHERE id=$1', [eventId])).rows[0];
          if (row.published_at) { published = true; break; }
          if (child.exitCode !== null) break;
          await delay(100);
        }
        expect(published).toBe(true);
        await stop();
      }
      const rows = await raw.xrevrange(streamKey, '+', '-', 'COUNT', 1000);
      const delivered = rows.map(([, fields]) => JSON.parse(fields[fields.indexOf('event') + 1]))
        .filter(event => eventIds.includes(event.id));
      expect(delivered.map(event => event.id).sort()).toEqual(eventIds.sort());
    } finally {
      await stop();
      const rows = await raw.xrevrange(streamKey, '+', '-', 'COUNT', 1000);
      const own = rows.filter(([, fields]) => {
        try { return eventIds.includes(JSON.parse(fields[fields.indexOf('event') + 1]).id); }
        catch { return false; }
      }).map(([id]) => id);
      if (own.length) await raw.xdel(streamKey, ...own);
    }
  });
});
