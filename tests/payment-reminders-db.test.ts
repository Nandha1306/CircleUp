import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrateExpenses } from '../services/expenses/src/migrate.js';
import { register } from '../services/expenses/src/routes.js';
import { receivePaymentReminder } from '../services/notifications/src/payment-reminders.js';
import { closePool } from '../services/notifications/src/db.js';
import { memberExport } from '../services/expenses/src/export.js';

const url = process.env.EXPENSES_TEST_URL ?? process.env.GROUPS_TEST_URL;
const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const group = id(1), other = id(2), creditor = id(3), debtor = id(4), third = id(5);
const member = { active: true, groupFeaturesAvailable: true, role: 1, currency: 'USD', region: 'US' };

describe.skipIf(!url)('payment reminders', () => {
  const schema = 'reminder_test_' + randomUUID().replaceAll('-', '');
  let admin: pg.Pool, db: pg.Pool;
  const app = Fastify();
  let caller = creditor;
  let inactive = '';
  const originalUrl = process.env.DATABASE_URL;

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: url });
    await admin.query('CREATE SCHEMA ' + schema);
    db = new pg.Pool({ connectionString: url, options: '-c search_path=' + schema });
    await migrateExpenses(db);
    for (const file of [
      '001_notification_foundation.sql', '002_delivery.sql', '005_arrival_event_id.sql',
      '005_poll_inbox.sql', '006_payment_reminders.sql',
    ]) {
      await db.query(readFileSync('services/notifications/migrations/' + file, 'utf8'));
    }
    const notificationUrl = new URL(url!);
    notificationUrl.searchParams.set('options', '-c search_path=' + schema);
    process.env.DATABASE_URL = notificationUrl.href;
    register(app, {
      pool: db,
      authenticate: () => caller,
      membership: async (_group, user) => ({ ...member, active: user !== inactive }),
    });
    await app.ready();
    for (const groupId of [group, other]) {
      const result = await app.inject({
        method: 'POST', url: '/v1/groups/' + groupId + '/expenses',
        headers: { 'idempotency-key': randomUUID() },
        payload: { description: 'Lunch', payerId: creditor, totalMinor: '100',
          split: { mode: 'equal', userIds: [debtor] } },
      });
      expect(result.statusCode).toBe(201);
    }
  });

  afterAll(async () => {
    await app.close();
    await closePool();
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
    await db?.end();
    if (admin) {
      await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await admin.end();
    }
  });

  function send(key: string, recipientId = debtor, groupId = group) {
    return app.inject({ method: 'POST', url: '/v1/groups/' + groupId + '/payment-reminders',
      headers: { 'idempotency-key': key }, payload: { recipientId } });
  }

  it('enforces authorization, exact input, and current debt', async () => {
    const path = '/v1/groups/' + group + '/payment-reminders';
    expect((await app.inject({ method: 'POST', url: path, payload: { recipientId: debtor } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: path, headers: { 'idempotency-key': randomUUID() },
      payload: { recipientId: debtor, senderId: third } })).statusCode).toBe(400);
    inactive = debtor;
    expect((await send(randomUUID())).statusCode).toBe(403);
    inactive = creditor;
    expect((await send(randomUUID())).statusCode).toBe(403);
    inactive = '';
    expect((await send(randomUUID(), third)).json().code).toBe('PAYMENT_REMINDER_NOT_OWED');
    caller = debtor;
    expect((await send(randomUUID(), creditor)).statusCode).toBe(409);
    caller = creditor;
  });

  it('serializes concurrent requests, replays keys, and respects the 24-hour boundary', async () => {
    const balancePath = '/v1/groups/' + group + '/balances';
    const before = (await app.inject({ method: 'GET', url: balancePath })).json();
    const key = randomUUID();
    const results = await Promise.all([send(key), send(key), send(randomUUID())]);
    expect(results.filter(r => r.statusCode === 201).length).toBeGreaterThanOrEqual(1);
    expect((await app.inject({ method: 'GET', url: balancePath })).json()).toEqual(before);
    const first = await send(key);
    // The competing key can win the race. Use the stored receipt's key in that case.
    const { rows: [receipt] } = await db.query('SELECT * FROM expense_payment_reminders WHERE group_id=$1', [group]);
    const replay = await send(receipt.idempotency_key);
    expect(replay.statusCode).toBe(201);
    expect(replay.json().id).toBe(receipt.id);
    expect((await send(receipt.idempotency_key, third)).statusCode).toBe(409);
    expect((await send(randomUUID())).statusCode).toBe(429);
    expect((await send(randomUUID(), debtor, other)).statusCode).toBe(201);
    expect((await db.query('SELECT count(*) FROM expense_payment_reminders WHERE group_id=$1', [group])).rows[0].count).toBe('1');
    expect(first.statusCode === 201 || first.statusCode === 429).toBe(true);
    await db.query("UPDATE expense_payment_reminders SET next_allowed_at=clock_timestamp() WHERE id=$1", [receipt.id]);
    expect((await send(randomUUID())).statusCode).toBe(201);
    const exported = await memberExport(db, debtor);
    expect(exported.paymentReminders.every(r => r.direction === 'received')).toBe(true);
    expect(JSON.stringify(exported.paymentReminders)).not.toContain(creditor);
  });

  it('rejects a new reminder after the debt is confirmed paid', async () => {
    caller = debtor;
    const payment = await app.inject({
      method: 'POST', url: '/v1/groups/' + group + '/settlements',
      headers: { 'idempotency-key': randomUUID() },
      payload: { toUserId: creditor, amountMinor: '100' },
    });
    expect(payment.statusCode).toBe(201);
    caller = creditor;
    const confirmation = await app.inject({
      method: 'POST', url: '/v1/groups/' + group + '/settlements/' + payment.json().id + '/confirm',
      headers: { 'idempotency-key': randomUUID() },
    });
    expect(confirmation.statusCode).toBe(200);
    expect((await send(randomUUID())).json().code).toBe('PAYMENT_REMINDER_NOT_OWED');
  });

  it('does not offer reminders for a soft-deleted expense', async () => {
    const fresh = id(10);
    const created = await app.inject({
      method: 'POST', url: '/v1/groups/' + fresh + '/expenses',
      headers: { 'idempotency-key': randomUUID() },
      payload: { description: 'Removed lunch', payerId: creditor, totalMinor: '100',
        split: { mode: 'equal', userIds: [debtor] } },
    });
    expect(created.statusCode).toBe(201);

    const deleted = await app.inject({
      method: 'DELETE', url: `/v1/groups/${fresh}/expenses/${created.json().id}`,
      headers: { 'idempotency-key': randomUUID() },
    });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json().deletedAt).toBeTruthy();

    expect((await send(randomUUID(), debtor, fresh)).json().code).toBe('PAYMENT_REMINDER_NOT_OWED');
    expect((await app.inject({ method: 'GET', url: `/v1/groups/${fresh}/balances` })).json().balances)
      .toEqual([]);
  });

  it('allows different debtor pairs in one circle and rolls back a failed outbox write', async () => {
    const fresh = id(8);
    const expense = await app.inject({
      method: 'POST', url: '/v1/groups/' + fresh + '/expenses',
      headers: { 'idempotency-key': randomUUID() },
      payload: { description: 'Shared', payerId: creditor, totalMinor: '100',
        split: { mode: 'equal', userIds: [debtor, third] } },
    });
    expect(expense.statusCode).toBe(201);
    await db.query(`CREATE FUNCTION fail_reminder_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.payload->>'type' = 'expense.reminder_requested' THEN RAISE EXCEPTION 'fixture failure'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER fail_reminder_outbox BEFORE INSERT ON expense_event_outbox
      FOR EACH ROW EXECUTE FUNCTION fail_reminder_outbox()`);
    const key = randomUUID();
    try {
      expect((await send(key, debtor, fresh)).statusCode).toBe(503);
      expect((await db.query('SELECT 1 FROM expense_payment_reminders WHERE group_id=$1', [fresh])).rowCount).toBe(0);
    } finally {
      await db.query('DROP TRIGGER fail_reminder_outbox ON expense_event_outbox; DROP FUNCTION fail_reminder_outbox()');
    }
    expect((await send(key, debtor, fresh)).statusCode).toBe(201);
    expect((await send(randomUUID(), third, fresh)).statusCode).toBe(201);
  });

  it('deduplicates envelope and business IDs, retries failures, and inserts inbox only', async () => {
    const event = (await db.query("SELECT payload FROM expense_event_outbox WHERE payload->>'type'='expense.reminder_requested' LIMIT 1")).rows[0].payload;
    const fail = vi.fn(async () => { throw Error('unavailable'); });
    await expect(receivePaymentReminder(event, fail)).rejects.toThrow();
    const eligible = vi.fn(async () => true);
    for (const invalid of [
      { ...event, source: 'groups' },
      { ...event, subject: randomUUID() },
      { ...event, data: { ...event.data, amount: '10' } },
    ]) await expect(receivePaymentReminder(invalid, eligible)).rejects.toThrow();
    expect(eligible).not.toHaveBeenCalled();
    await Promise.all([receivePaymentReminder(event, eligible), receivePaymentReminder(event, eligible)]);
    await receivePaymentReminder({ ...event, id: randomUUID() }, eligible);
    const rows = await db.query('SELECT * FROM notifications WHERE event_id=$1', [event.id]);
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0]).toMatchObject({ user_id: debtor, title: 'Payment reminder' });
    expect((await db.query('SELECT * FROM notification_delivery')).rowCount).toBe(0);
    const skipped = { ...event, id: randomUUID(), subject: randomUUID() };
    skipped.data = { ...event.data, reminderId: skipped.subject };
    await receivePaymentReminder(skipped, async () => false);
    await receivePaymentReminder(skipped, eligible);
    expect((await db.query('SELECT * FROM notifications WHERE event_id=$1', [skipped.id])).rowCount).toBe(0);
    await expect(receivePaymentReminder({ ...event, data: { ...event.data, amount: '10' } }, eligible)).rejects.toThrow();
  });
});
