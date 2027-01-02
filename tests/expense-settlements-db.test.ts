import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrateExpenses } from '../services/expenses/src/migrate.js';
import { register } from '../services/expenses/src/routes.js';
import type { ExpenseMember } from '../services/expenses/src/membership.js';

const url = process.env.EXPENSES_TEST_URL ?? process.env.GROUPS_TEST_URL;
const group = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const sender = 'aaaaaaaa-0000-4000-8000-000000000001';
const recipient = 'bbbbbbbb-0000-4000-8000-000000000002';
const third = 'cccccccc-0000-4000-8000-000000000003';
const member: ExpenseMember = { active: true, groupFeaturesAvailable: true, role: 1, currency: 'USD', region: 'US' };
const input = { toUserId: recipient, amountMinor: '500' };
const key = 'settlement-key-000001';

describe.skipIf(!url)('settlements PostgreSQL and HTTP', () => {
  const schema = 'settlement_test_' + randomUUID().replaceAll('-', '');
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof Fastify>;
  const members = new Map<string, ExpenseMember>();

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}`, max: 10 });
    await migrateExpenses(pool);
    await migrateExpenses(pool);
    app = Fastify();
    register(app, {
      pool,
      authenticate: request => {
        const user = request.headers.authorization?.replace(/^Bearer /, '');
        return [sender, recipient, third].includes(user?.toLowerCase() ?? '') ? user : undefined;
      },
      membership: async (groupId, userId) => members.get(groupId + ':' + userId) ?? { ...member, active: false },
    });
    await app.ready();
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE expense_parent_decision_receipts,expense_parent_payment_requests,expense_mutation_receipts, expense_payment_reminders, expense_confirmation_receipts, expense_settlements, expense_event_outbox, expense_shares, expenses, expense_ledgers');
    await pool.query('UPDATE expense_policy SET enabled=true');
    members.clear();
    for (const groupId of [group, other]) {
      for (const user of [sender, recipient, third]) members.set(groupId + ':' + user, member);
    }
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    if (admin) {
      try { await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); }
      finally { await admin.end(); }
    }
  });

  function create(payload: unknown = input, requestKey = key, actor = sender, groupId = group) {
    return app.inject({
      method: 'POST', url: `/v1/groups/${groupId}/settlements`,
      headers: { authorization: 'Bearer ' + actor, 'idempotency-key': requestKey },
      payload: payload as object,
    });
  }

  function confirm(id: string, requestKey = key, actor = recipient, groupId = group, payload?: object) {
    return app.inject({
      method: 'POST', url: `/v1/groups/${groupId}/settlements/${id}/confirm`,
      headers: { authorization: 'Bearer ' + actor, 'idempotency-key': requestKey },
      ...(payload === undefined ? {} : { payload }),
    });
  }

  function received(payload: unknown, requestKey = 'received-key-000001', actor = recipient) {
    return app.inject({
      method: 'POST',
      url: `/v1/groups/${group}/settlements/received`,
      headers: { authorization: 'Bearer ' + actor, 'idempotency-key': requestKey },
      payload: payload as object,
    });
  }

  function close(id: string, action: 'cancel' | 'reject', actor: string) {
    return app.inject({
      method: 'POST',
      url: `/v1/groups/${group}/settlements/${id}/${action}`,
      headers: { authorization: 'Bearer ' + actor },
    });
  }

  function balances(actor = sender, groupId = group, query = '') {
    return app.inject({
      method: 'GET', url: `/v1/groups/${groupId}/balances${query}`,
      headers: { authorization: 'Bearer ' + actor },
    });
  }

  async function count(table: 'expense_settlements' | 'expense_confirmation_receipts' | 'expense_event_outbox') {
    return Number((await pool.query(`SELECT count(*) FROM ${table}`)).rows[0].count);
  }

  /** Confirmation messages only; recording a payment also queues one of its own. */
  async function confirmations() {
    return Number((await pool.query(
      "SELECT count(*) FROM expense_event_outbox WHERE payload->>'type'='settlement.confirmed'")).rows[0].count);
  }

  async function seedExpense(requestKey = 'expense-seed-000001') {
    const result = await app.inject({
      method: 'POST', url: `/v1/groups/${group}/expenses`,
      headers: { authorization: 'Bearer ' + recipient, 'idempotency-key': requestKey },
      payload: {
        description: 'Lunch', payerId: recipient, totalMinor: '1000',
        split: { mode: 'equal', userIds: [sender, recipient] },
      },
    });
    expect(result.statusCode).toBe(201);
  }

  function history(query = '', actor = sender, groupId = group) {
    return app.inject({ method: 'GET', url: `/v1/groups/${groupId}/settlements${query}`,
      headers: { authorization: 'Bearer ' + actor } });
  }

  it('pages pending and confirmed payments deterministically without leaking storage fields', async () => {
    const first = (await create(input, 'history-payment-0001')).json();
    await confirm(first.id);
    const second = (await create({ ...input, amountMinor: '501' }, 'history-payment-0002')).json();
    await create(input, 'other-group-payment-001', sender, other);
    // Equal timestamps exercise the UUID tie-breaker independently of clock resolution.
    await pool.query('UPDATE expense_settlements SET created_at=$1 WHERE group_id=$2',
      ['2026-12-24T12:00:00.000Z', group]);
    const page = await history('?limit=1', third);
    expect(page.statusCode).toBe(200);
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.json().items).toHaveLength(1);
    const next = await history('?limit=1&cursor=' + encodeURIComponent(page.json().nextCursor));
    expect(next.statusCode).toBe(200);
    expect(next.json().nextCursor).toBeUndefined();
    const items = [...page.json().items, ...next.json().items];
    expect(items.map(item => item.id)).toEqual([first.id, second.id].sort().reverse());
    expect(items.find(item => item.id === first.id).status).toBe('confirmed');
    expect(items.find(item => item.id === second.id).status).toBe('pending');
    for (const item of items) expect(Object.keys(item).sort()).toEqual(
      ['amountMinor', 'fromUserId', 'id', 'status', 'toUserId']);
    expect((await history('', sender, other)).json().items).toHaveLength(1);
    expect((await history('?cursor=' + page.json().nextCursor, sender, other)).statusCode).toBe(400);
  });

  it('protects payment history with authentication, membership, feature and currency checks', async () => {
    expect((await history('', 'invalid')).statusCode).toBe(401);
    for (const change of [{ active: false }, { groupFeaturesAvailable: false }, { role: 3 }]) {
      members.set(group + ':' + sender, { ...member, ...change });
      expect((await history()).statusCode).toBe(403);
    }
    members.set(group + ':' + sender, member);
    await create();
    members.set(group + ':' + sender, { ...member, currency: 'GBP' });
    expect((await history()).statusCode).toBe(503);
    members.set(group + ':' + sender, member);
    await pool.query('UPDATE expense_policy SET enabled=false');
    expect((await history()).statusCode).toBe(403);
  });

  it('rejects invalid payment pagination and accepts an empty group history', async () => {
    expect((await history()).json()).toEqual({ items: [] });
    for (const query of ['?limit=0', '?limit=101', '?limit=1.5', '?cursor=bad',
      '?limit=1&limit=2', '?status=pending', '?cursor=']) {
      expect((await history(query)).statusCode, query).toBe(400);
    }
    const expenseCursor = Buffer.from(JSON.stringify({ groupId: group,
      createdAt: '2026-12-24T12:00:00.000Z', id: group })).toString('base64url');
    expect((await history('?cursor=' + expenseCursor)).statusCode).toBe(400);
  });

  it('uses current policy for an active receiver after the circle changes region', async () => {
    const settlement = (await create()).json();
    members.set(group + ':' + recipient, { ...member, region: 'GB' });
    await pool.query(
      "INSERT INTO expense_policy_overrides(scope_type,scope_id,enabled,revision) VALUES('region','GB',false,2)",
    );

    try {
      const response = await confirm(settlement.id);

      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe('EXPENSES_DISABLED');
    } finally {
      await pool.query("DELETE FROM expense_policy_overrides WHERE scope_type='region' AND scope_id='GB'");
    }
  });

  it('changes balances only after the recipient confirms receipt', async () => {
    expect((await balances()).json()).toEqual({ currency: 'USD', balances: [], suggestedPayments: [] });
    await seedExpense();
    const before = (await balances()).json();
    expect(before.balances).toEqual([
      { userId: sender, netMinor: '-500' }, { userId: recipient, netMinor: '500' },
    ]);
    expect(before.suggestedPayments).toEqual([{ fromUserId: sender, toUserId: recipient, amountMinor: '500' }]);
    const pending = await create();
    expect(pending.statusCode).toBe(201);
    const settlement = pending.json();
    expect(settlement).toEqual({
      id: expect.any(String), fromUserId: sender, toUserId: recipient, amountMinor: '500', status: 'pending',
    });
    expect((await balances()).json()).toEqual(before);
    const confirmed = await confirm(settlement.id);
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json()).toEqual({ ...settlement, status: 'confirmed' });
    expect((await balances()).json()).toEqual({
      currency: 'USD', balances: [
        { userId: sender, netMinor: '0' }, { userId: recipient, netMinor: '0' },
      ], suggestedPayments: [],
    });
    const events = await pool.query("SELECT payload FROM expense_event_outbox WHERE payload->>'type'='settlement.confirmed'");
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0].payload).toMatchObject({
      type: 'settlement.confirmed', version: 1, source: 'expenses', subject: group,
      requestId: expect.any(String), data: { groupId: group, settlementId: settlement.id, actorId: recipient, payerId: sender },
    });
    expect((await create()).json()).toEqual(confirmed.json());
  });

  it('checks identity, membership, feature, currency and policy on every operation and retry', async () => {
    expect((await balances('invalid')).statusCode).toBe(401);
    expect((await create(input, key, 'invalid')).statusCode).toBe(401);
    const created = (await create()).json();
    expect((await confirm(created.id, key, 'invalid')).statusCode).toBe(401);
    expect((await confirm(created.id, key, sender)).statusCode).toBe(403);
    expect((await confirm(created.id, key, third)).statusCode).toBe(403);
    expect((await confirm(created.id, key, recipient, other)).statusCode).toBe(404);
    members.set(group + ':' + recipient, { ...member, active: false });
    expect((await create()).statusCode).toBe(201);
    expect((await confirm(created.id)).statusCode).toBe(200);
    members.set(group + ':' + recipient, { ...member, currency: '' });
    expect((await confirm(created.id)).statusCode).toBe(503);
    members.set(group + ':' + recipient, { ...member, groupFeaturesAvailable: false });
    expect((await confirm(created.id)).statusCode).toBe(403);
    members.set(group + ':' + recipient, member);
    expect((await confirm(created.id)).statusCode).toBe(200);
    members.set(group + ':' + recipient, { ...member, role: 0 });
    expect((await confirm(created.id)).statusCode).toBe(403);
    expect((await balances(recipient)).statusCode).toBe(403);
    members.set(group + ':' + recipient, member);
    await pool.query('UPDATE expense_policy SET enabled=false');
    expect((await balances()).statusCode).toBe(403);
    expect((await create()).statusCode).toBe(403);
    expect((await confirm(created.id)).statusCode).toBe(403);
  });

  it('allows receipt after sender departure and retains historical balances', async () => {
    await seedExpense();
    const settlement = (await create()).json();
    members.set(group + ':' + sender, { ...member, active: false });
    expect((await confirm(settlement.id)).statusCode).toBe(200);
    const result = (await balances(recipient)).json();
    expect(result.balances).toEqual([
      { userId: sender, netMinor: '0' }, { userId: recipient, netMinor: '0' },
    ]);
  });

  it('records a payment received from a departed member only up to the balance owed', async () => {
    await seedExpense();
    expect((await received({ toUserId: sender, amountMinor: '500' })).statusCode).toBe(400);
    expect((await received({ fromUserId: sender, amountMinor: '500' })).statusCode).toBe(409);
    members.set(group + ':' + sender, { ...member, active: false });

    expect((await received({ fromUserId: sender, amountMinor: '501' })).statusCode).toBe(409);
    const recorded = await received({ fromUserId: sender, amountMinor: '500' });
    expect(recorded.statusCode).toBe(201);
    expect(recorded.json()).toMatchObject({
      fromUserId: sender,
      toUserId: recipient,
      amountMinor: '500',
      status: 'confirmed',
    });
    expect((await received({ fromUserId: sender, amountMinor: '500' })).json()).toEqual(recorded.json());
    expect((await balances(recipient)).json().suggestedPayments).toEqual([]);
    expect((await pool.query(
      "SELECT count(*) FROM expense_event_outbox WHERE payload->>'type'='settlement.created'",
    )).rows[0].count).toBe('1');
  });

  it('lets a current payer settle a departed receiver without overpaying', async () => {
    await seedExpense();
    members.set(group + ':' + recipient, { ...member, active: false });

    expect((await create({ ...input, amountMinor: '501' })).statusCode).toBe(409);
    const result = await create();
    expect(result.statusCode).toBe(201);
    expect(result.json()).toMatchObject({ toUserId: recipient, amountMinor: '500', status: 'pending' });
    const { rows: [saved] } = await pool.query(
      'SELECT region,organization_id FROM expense_settlements WHERE id=$1',
      [result.json().id],
    );
    expect(saved).toEqual({ region: 'US', organization_id: null });
  });

  it('allows only the named departed receiver to confirm their pending payment', async () => {
    await seedExpense();
    const settlement = (await create()).json();
    members.set(group + ':' + recipient, { ...member, active: false });

    expect((await confirm(settlement.id, key, third)).statusCode).toBe(403);
    expect((await confirm(settlement.id)).statusCode).toBe(200);
    expect((await balances(recipient)).statusCode).toBe(403);
    expect((await pool.query(
      "SELECT count(*) FROM expense_event_outbox WHERE payload->>'type'='settlement.confirmed'",
    )).rows[0].count).toBe('1');
  });

  it('cancels or rejects a pending payment once and serializes confirmation against cancellation', async () => {
    await seedExpense();
    const cancelled = (await create()).json();
    expect((await close(cancelled.id, 'cancel', sender)).statusCode).toBe(204);
    expect((await close(cancelled.id, 'cancel', sender)).statusCode).toBe(204);
    expect((await confirm(cancelled.id)).statusCode).toBe(409);
    const { rows: [cancelEvent] } = await pool.query(
      `SELECT payload FROM expense_event_outbox
       WHERE payload->>'type'='settlement.cancelled'
         AND payload->'data'->>'settlementId'=$1`,
      [cancelled.id],
    );
    expect(cancelEvent.payload.data).toEqual({
      groupId: group,
      settlementId: cancelled.id,
      actorId: sender,
    });

    const rejected = (await create(input, 'settlement-reject-001')).json();
    expect((await close(rejected.id, 'reject', recipient)).statusCode).toBe(204);
    expect((await close(rejected.id, 'reject', recipient)).statusCode).toBe(204);
    expect((await close(rejected.id, 'cancel', sender)).statusCode).toBe(409);

    const raced = (await create(input, 'settlement-race-0001')).json();
    const [confirmed, cancelledAtSameTime] = await Promise.all([
      confirm(raced.id, 'confirm-race-key-001'),
      close(raced.id, 'cancel', sender),
    ]);
    expect([confirmed.statusCode, cancelledAtSameTime.statusCode].filter(status =>
      status === 200 || status === 204,
    )).toHaveLength(1);
    expect([confirmed.statusCode, cancelledAtSameTime.statusCode].filter(status =>
      status === 409,
    )).toHaveLength(1);

    const closed = await pool.query(
      "SELECT status FROM expense_settlements WHERE id=$1",
      [raced.id],
    );
    expect(['confirmed', 'cancelled']).toContain(closed.rows[0].status);
    const cancelledEvents = Number((await pool.query(
      "SELECT count(*) FROM expense_event_outbox WHERE payload->>'type'='settlement.cancelled'",
    )).rows[0].count);
    expect(cancelledEvents).toBe(closed.rows[0].status === 'cancelled' ? 3 : 2);
    const balancesAfter = (await balances()).json().balances as { netMinor: string }[];
    expect(balancesAfter.reduce((sum, row) => sum + BigInt(row.netMinor), 0n)).toBe(0n);
  });

  it('validates input, keys, currency and query parameters', async () => {
    for (const amountMinor of ['0', '-1', '01', '1.5', '1000000000000000000', 1, '1\n']) {
      expect((await create({ ...input, amountMinor })).statusCode).toBe(400);
    }
    expect((await create({ ...input, fromUserId: third })).statusCode).toBe(400);
    expect((await create({ ...input, toUserId: sender.toUpperCase() })).statusCode).toBe(400);
    expect((await create({ ...input, toUserId: 'invalid' })).statusCode).toBe(400);
    expect((await create(input, 'short')).statusCode).toBe(400);
    expect((await balances(sender, group, '?extra=1')).statusCode).toBe(400);
    const created = (await create()).json();
    expect((await confirm(created.id, 'short')).statusCode).toBe(400);
    expect((await confirm(created.id, key, recipient, group, {})).statusCode).toBe(400);
    members.set(group + ':' + sender, { ...member, currency: 'EUR' });
    members.set(group + ':' + recipient, { ...member, currency: 'EUR' });
    expect((await balances()).statusCode).toBe(503);
    expect((await create()).statusCode).toBe(409);
    expect((await confirm(created.id)).statusCode).toBe(409);
    members.set(group + ':' + sender, member);
    expect((await create()).statusCode).toBe(503);
  });

  it('serializes duplicate creations and confirmations and scopes confirmation keys', async () => {
    const created = await Promise.all(Array.from({ length: 8 }, () => create(input, key, sender.toUpperCase())));
    expect(created.map(result => result.statusCode)).toEqual(Array(8).fill(201));
    expect(new Set(created.map(result => result.json().id)).size).toBe(1);
    const id = created[0].json().id;
    expect((await create({ ...input, amountMinor: '501' })).statusCode).toBe(409);
    const confirmed = await Promise.all(Array.from({ length: 8 }, (_, index) =>
      confirm(id, index % 2 ? key : 'confirm-key-0000002')));
    expect(confirmed.map(result => result.statusCode)).toEqual(Array(8).fill(200));
    expect(confirmed.every(result => result.json().status === 'confirmed')).toBe(true);
    const second = (await create(input, 'settlement-key-000002')).json();
    expect((await confirm(second.id, key)).statusCode).toBe(409);
    expect(await count('expense_settlements')).toBe(2);
    expect(await count('expense_confirmation_receipts')).toBe(2);
    expect(await confirmations()).toBe(1);
    expect((await confirm(second.id, 'confirm-key-0000003')).statusCode).toBe(200);
    expect(await confirmations()).toBe(2);
    // Eight retries of one payment queued a single "created" message.
    expect(await count('expense_event_outbox')).toBe(4);
  });

  it('rolls back receipt and status when the outbox insert fails', async () => {
    const settlement = (await create()).json();
    await pool.query('ALTER TABLE expense_event_outbox ADD CONSTRAINT reject_test CHECK (false) NOT VALID');
    try {
      expect((await confirm(settlement.id)).statusCode).toBe(503);
      expect(await count('expense_confirmation_receipts')).toBe(0);
      expect(await confirmations()).toBe(0);
      const { rows: [row] } = await pool.query('SELECT status,confirmed_at FROM expense_settlements WHERE id=$1', [settlement.id]);
      expect(row).toEqual({ status: 'pending', confirmed_at: null });
    } finally {
      await pool.query('ALTER TABLE expense_event_outbox DROP CONSTRAINT reject_test');
    }
    expect((await confirm(settlement.id)).statusCode).toBe(200);
  });

  it('blocks a second pending payment beyond the owed balance while allowing retries, new debt and re-recording after close', async () => {
    await seedExpense('expense-seed-000001');

    const first = await create(input, 'dup-pending-key-0001');
    expect(first.statusCode).toBe(201);
    expect((await create(input, 'dup-pending-key-0001')).json()).toEqual(first.json());

    const duplicate = await create(input, 'dup-pending-key-0002');
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json().code).toBe('SETTLEMENT_BALANCE_EXCEEDED');
    expect(await count('expense_settlements')).toBe(1);

    expect((await close(first.json().id, 'cancel', sender)).statusCode).toBe(204);
    const afterCancel = await create(input, 'dup-pending-key-0003');
    expect(afterCancel.statusCode).toBe(201);

    await seedExpense('expense-seed-000002');
    const secondDebt = await create(input, 'dup-pending-key-0004');
    expect(secondDebt.statusCode).toBe(201);
    const overNewDebt = await create({ ...input, amountMinor: '1' }, 'dup-pending-key-0005');
    expect(overNewDebt.statusCode).toBe(409);
    expect(overNewDebt.json().code).toBe('SETTLEMENT_BALANCE_EXCEEDED');

    expect((await close(afterCancel.json().id, 'reject', recipient)).statusCode).toBe(204);
    expect((await create(input, 'dup-pending-key-0006')).statusCode).toBe(201);
  });

  it('allows only one of two concurrent payments for the same pending debt', async () => {
    await seedExpense('expense-seed-000001');

    const results = await Promise.all([
      create(input, 'race-pending-key-001'),
      create(input, 'race-pending-key-002'),
    ]);

    expect(results.map(result => result.statusCode).sort()).toEqual([201, 409]);
    expect(results.find(result => result.statusCode === 409)?.json().code).toBe('SETTLEMENT_BALANCE_EXCEEDED');
    expect(await count('expense_settlements')).toBe(1);
  });
});
