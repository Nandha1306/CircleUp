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
const actor = 'aaaaaaaa-0000-4000-8000-000000000001';
const payer = 'bbbbbbbb-0000-4000-8000-000000000002';
const third = 'cccccccc-0000-4000-8000-000000000003';
const body = {
  description: ' Lunch ', payerId: payer, totalMinor: '1001',
  split: { mode: 'equal', userIds: [third, actor] },
};
const baseMember: ExpenseMember = {
  active: true, groupFeaturesAvailable: true, role: 1, currency: 'USD', region: 'US',
};

describe.skipIf(!url)('expenses PostgreSQL and HTTP', () => {
  const schema = 'expense_test_' + randomUUID().replaceAll('-', '');
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof Fastify>;
  let members: Map<string, ExpenseMember>;
  let calls: string[];

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}`, max: 10 });
    await migrateExpenses(pool);
    await migrateExpenses(pool);
    app = Fastify();
    members = new Map();
    calls = [];
    register(app, {
      pool,
      authenticate: req => req.headers.authorization === 'Bearer test' ? actor : undefined,
      membership: async (groupId, userId) => {
        calls.push(groupId + ':' + userId);
        return members.get(groupId + ':' + userId) ?? { ...baseMember, active: false };
      },
    });
    await app.ready();
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE expense_parent_decision_receipts,expense_parent_payment_requests,expense_mutation_receipts, expense_payment_reminders, expense_confirmation_receipts, expense_settlements, expense_event_outbox, expense_shares, expenses, expense_ledgers');
    await pool.query('UPDATE expense_policy SET enabled=true');
    members.clear();
    calls.length = 0;
    for (const groupId of [group, other]) {
      for (const userId of [actor, payer, third]) members.set(groupId + ':' + userId, baseMember);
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

  function post(key = 'test-key-000000001', payload: unknown = body, groupId = group, auth = 'Bearer test') {
    return app.inject({
      method: 'POST', url: `/v1/groups/${groupId}/expenses`,
      headers: { authorization: auth, 'idempotency-key': key }, payload: payload as object,
    });
  }

  function list(query = '', groupId = group, auth = 'Bearer test') {
    return app.inject({ method: 'GET', url: `/v1/groups/${groupId}/expenses${query}`,
      headers: { authorization: auth } });
  }

  async function count(table: 'expenses' | 'expense_shares' | 'expense_event_outbox') {
    return Number((await pool.query(`SELECT count(*) FROM ${table}`)).rows[0].count);
  }

  it('checks actor, payer and all participants and stores one event atomically', async () => {
    const response = await post();
    expect(response.statusCode).toBe(201);
    const expense = response.json();
    expect(expense).toMatchObject({ description: 'Lunch', payerId: payer, totalMinor: '1001', currency: 'USD' });
    expect(expense.split.mode).toBe('equal');
    expect(new Set(expense.split.userIds)).toEqual(new Set(body.split.userIds));
    expect(expense.shares).toEqual([
      { userId: actor, amountMinor: '501' }, { userId: third, amountMinor: '500' },
    ]);
    expect(new Set(calls)).toEqual(new Set([actor, payer, third].map(id => group + ':' + id)));
    const { rows: [event] } = await pool.query('SELECT payload FROM expense_event_outbox');
    expect(event.payload).toMatchObject({
      type: 'expense.created', version: 1, source: 'expenses', subject: group,
      data: { groupId: group, expenseId: expense.id, actorId: actor },
    });
    expect(event.payload.requestId).toBeTruthy();
    expect((await list()).json().items).toEqual([expense]);
  });

  it('rejects missing identity, inactive users, disabled features, and missing currency', async () => {
    expect((await post(undefined, body, group, 'Bearer invalid')).statusCode).toBe(401);
    expect((await list('', group, 'Bearer invalid')).statusCode).toBe(401);
    members.set(group + ':' + actor, { ...baseMember, role: 0 });
    expect((await post()).statusCode).toBe(403);
    expect((await list()).statusCode).toBe(403);
    members.set(group + ':' + actor, { ...baseMember, groupFeaturesAvailable: false });
    expect((await post()).statusCode).toBe(403);
    members.set(group + ':' + actor, { ...baseMember, currency: '' });
    expect((await post()).statusCode).toBe(503);
    expect(await count('expenses')).toBe(0);
  });

  it('checks payer and every participant even on retries, including zero shares', async () => {
    expect((await post()).statusCode).toBe(201);
    members.set(group + ':' + payer, { ...baseMember, active: false });
    expect((await post()).statusCode).toBe(403);
    members.set(group + ':' + payer, baseMember);
    members.set(group + ':' + third, { ...baseMember, active: false });
    const fixed = { ...body, split: { mode: 'fixed', shares: [
      { userId: actor, amountMinor: '1001' }, { userId: third, amountMinor: '0' },
    ] } };
    expect((await post('test-key-000000002', fixed)).statusCode).toBe(403);
    expect(await count('expenses')).toBe(1);
  });

  it('rejects invalid input and keys, and enforces the local policy', async () => {
    expect((await post('short')).statusCode).toBe(400);
    expect((await post(undefined, { ...body, actorId: third })).statusCode).toBe(400);
    expect((await post(undefined, { ...body, totalMinor: '0' })).statusCode).toBe(400);
    expect((await post(undefined, { ...body, split: { mode: 'equal', userIds: [actor, actor.toUpperCase()] } })).statusCode).toBe(400);
    expect((await list('?limit=0')).statusCode).toBe(400);
    expect((await list('?limit=101')).statusCode).toBe(400);
    expect((await list('?cursor=invalid')).statusCode).toBe(400);
    await pool.query('UPDATE expense_policy SET enabled=false');
    expect((await post()).statusCode).toBe(403);
    expect((await list()).statusCode).toBe(403);
    expect(await count('expenses')).toBe(0);
  });

  it('serializes concurrent idempotent writes and rejects changed payloads', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => post()));
    expect(results.map(r => r.statusCode)).toEqual(Array(8).fill(201));
    expect(new Set(results.map(r => r.json().id)).size).toBe(1);
    expect((await post(undefined, { ...body, description: 'Dinner' })).statusCode).toBe(409);
    expect(await count('expenses')).toBe(1);
    expect(await count('expense_shares')).toBe(2);
    expect(await count('expense_event_outbox')).toBe(1);
  });

  it('uses group-scoped keyset pages and rejects cursors from another group', async () => {
    for (let i = 0; i < 3; i++) expect((await post('test-page-key-00000' + i)).statusCode).toBe(201);
    expect((await post('test-page-key-000000', body, other)).statusCode).toBe(201);
    const first = (await list('?limit=2')).json();
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).toBeTruthy();
    const second = (await list('?limit=2&cursor=' + first.nextCursor)).json();
    expect(second.items).toHaveLength(1);
    expect(new Set([...first.items, ...second.items].map(item => item.id)).size).toBe(3);
    expect((await list('?cursor=' + first.nextCursor, other)).statusCode).toBe(400);
    members.set(other + ':' + actor, { ...baseMember, active: false });
    expect((await list('', other)).statusCode).toBe(403);
  });

  it('rejects currency changes and rolls back all rows if the outbox fails', async () => {
    await pool.query('ALTER TABLE expense_event_outbox ADD CONSTRAINT reject_test CHECK (false) NOT VALID');
    try {
      expect((await post()).statusCode).toBe(503);
      expect(await count('expenses')).toBe(0);
      expect(await count('expense_shares')).toBe(0);
      expect(await count('expense_event_outbox')).toBe(0);
      expect((await pool.query('SELECT count(*) FROM expense_ledgers')).rows[0].count).toBe('0');
    } finally {
      await pool.query('ALTER TABLE expense_event_outbox DROP CONSTRAINT reject_test');
    }
    expect((await post()).statusCode).toBe(201);
    for (const id of [actor, payer, third]) members.set(group + ':' + id, { ...baseMember, currency: 'EUR' });
    expect((await post('test-key-000000002')).statusCode).toBe(409);
    expect(await count('expenses')).toBe(1);
  });

  it('enforces the share total at commit', async () => {
    const expense = (await post()).json();
    await expect(pool.query('UPDATE expense_shares SET amount_minor=0 WHERE expense_id=$1', [expense.id]))
      .rejects.toThrow();
    expect((await list()).json().items[0].shares).toEqual(expense.shares);
  });

  it('allows creator or owner to edit idempotently and rejects other members', async () => {
    const created = (await post()).json();
    expect(created).toMatchObject({ actorId: actor, deletedAt: null, locked: false });

    const editBody = {
      description: 'Dinner', payerId: actor, totalMinor: '2000',
      split: { mode: 'equal', userIds: [actor, third] },
    };
    const edit = (key: string, payload: unknown = editBody, auth = 'Bearer test') =>
      app.inject({
        method: 'PUT',
        url: `/v1/groups/${group}/expenses/${created.id}`,
        headers: { authorization: auth, 'idempotency-key': key },
        payload: payload as object,
      });

    // Creator edits successfully and replays idempotently.
    const first = await edit('edit-key-000000001');
    expect(first.statusCode).toBe(200);
    const updated = first.json();
    expect(updated).toMatchObject({
      id: created.id,
      actorId: actor,
      description: 'Dinner',
      payerId: actor,
      totalMinor: '2000',
      deletedAt: null,
      locked: false,
    });
    expect(updated.shares).toEqual([
      { userId: actor, amountMinor: '1000' },
      { userId: third, amountMinor: '1000' },
    ]);

    const replay = await edit('edit-key-000000001');
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(updated);

    // Same key with different payload conflicts.
    expect((await edit('edit-key-000000001', { ...editBody, description: 'Other' })).statusCode).toBe(409);

    // Non-creator member (role 1) is denied.
    await pool.query('UPDATE expenses SET actor_id=$2 WHERE id=$1', [created.id, payer]);
    members.set(group + ':' + actor, { ...baseMember, role: 1 });
    expect((await edit('edit-key-000000002')).statusCode).toBe(403);

    // Circle owner (role 2) is allowed to edit another member's expense.
    members.set(group + ':' + actor, { ...baseMember, role: 2 });
    const ownerEdit = await edit('edit-key-000000003', { ...editBody, description: 'Owner fixed' });
    expect(ownerEdit.statusCode).toBe(200);
    expect(ownerEdit.json().description).toBe('Owner fixed');

    // One message per saved edit; the replay and the refused requests add none.
    const { rows } = await pool.query(
      "SELECT payload FROM expense_event_outbox WHERE payload->>'type'='expense.updated'");
    expect(rows).toHaveLength(2);
    expect(rows[0].payload.data).toEqual({ groupId: group, expenseId: created.id, actorId: actor });
  });

  it('preserves the selected split type through edits', async () => {
    const created = (await post()).json();
    const edit = (key: string, split: unknown) =>
      app.inject({
        method: 'PUT',
        url: `/v1/groups/${group}/expenses/${created.id}`,
        headers: { authorization: 'Bearer test', 'idempotency-key': key },
        payload: { description: 'Lunch again', payerId: payer, totalMinor: '1001', split },
      });

    const fixed = { mode: 'fixed', shares: [
      { userId: actor, amountMinor: '601' }, { userId: third, amountMinor: '400' },
    ] };
    expect((await edit('split-edit-fixed-001', fixed)).json().split).toEqual(fixed);

    const percent = { mode: 'percent', shares: [
      { userId: actor, basisPoints: 2500 }, { userId: third, basisPoints: 7500 },
    ] };
    expect((await edit('split-edit-percent-01', percent)).json().split).toEqual(percent);
  });

  it('keeps departed shares from increasing and refuses a departed payer', async () => {
    const created = (await post()).json();
    members.set(group + ':' + third, { ...baseMember, active: false });
    const edit = (key: string, payerId: string, firstShare: string, pastShare: string) =>
      app.inject({
        method: 'PUT',
        url: `/v1/groups/${group}/expenses/${created.id}`,
        headers: { authorization: 'Bearer test', 'idempotency-key': key },
        payload: {
          description: 'Lunch updated', payerId, totalMinor: '1001',
          split: { mode: 'fixed', shares: [
            { userId: actor, amountMinor: firstShare },
            { userId: third, amountMinor: pastShare },
          ] },
        },
      });

    const kept = await edit('past-member-keep-001', payer, '601', '400');
    expect(kept.statusCode).toBe(200);
    expect(kept.json().shares.find((share: { userId: string }) => share.userId === third).amountMinor)
      .toBe('400');
    const eventsBefore = await count('expense_event_outbox');

    const raised = await edit('past-member-raise-001', payer, '600', '401');
    expect(raised.statusCode).toBe(409);
    expect(raised.json().code).toBe('PAST_MEMBER_SHARE');
    expect((await edit('past-member-payer-01', third, '601', '400')).json().code)
      .toBe('PAST_MEMBER_SHARE');
    expect(await count('expense_event_outbox')).toBe(eventsBefore);

    // Keeping the original payer is safe even if that payer has since left.
    members.set(group + ':' + payer, { ...baseMember, active: false });
    expect((await edit('past-member-original-payer', payer, '601', '400')).statusCode).toBe(200);
  });

  it('reports expense availability to active members while the feature is off', async () => {
    const availability = (groupId = group, auth = 'Bearer test') =>
      app.inject({
        method: 'GET',
        url: `/v1/groups/${groupId}/expenses/availability`,
        headers: { authorization: auth },
      });

    expect((await availability()).json()).toEqual({ enabled: true });
    await pool.query(
      `INSERT INTO expense_policy_overrides(scope_type,scope_id,enabled,revision)
       VALUES('region','US',false,2)`,
    );
    expect((await availability()).json()).toEqual({ enabled: false });
    await pool.query("DELETE FROM expense_policy_overrides WHERE scope_type='region' AND scope_id='US'");
    await pool.query('UPDATE expense_policy SET enabled=false');
    expect((await availability()).json()).toEqual({ enabled: false });
    await pool.query('UPDATE expense_policy SET enabled=true');
    members.set(group + ':' + actor, { ...baseMember, groupFeaturesAvailable: false });
    expect((await availability()).json()).toEqual({ enabled: false });
    members.set(group + ':' + actor, { ...baseMember, active: false });
    expect((await availability()).statusCode).toBe(403);
  });

  it('soft-deletes while keeping history and excluding deleted expenses from balances', async () => {
    const created = (await post()).json();
    const del = (key: string) =>
      app.inject({
        method: 'DELETE',
        url: `/v1/groups/${group}/expenses/${created.id}`,
        headers: { authorization: 'Bearer test', 'idempotency-key': key },
      });

    const first = await del('del-key-0000000001');
    expect(first.statusCode).toBe(200);
    expect(first.json().deletedAt).toBeTruthy();

    // Idempotent replay succeeds.
    expect((await del('del-key-0000000001')).statusCode).toBe(200);
    expect((await pool.query(
      "SELECT 1 FROM expense_event_outbox WHERE payload->>'type'='expense.deleted'")).rowCount).toBe(1);

    // New delete or edit key on a deleted expense returns 409 EXPENSE_DELETED.
    const repeat = await del('del-key-0000000002');
    expect(repeat.statusCode).toBe(409);
    expect(repeat.json().code).toBe('EXPENSE_DELETED');
    const editDeleted = await app.inject({
      method: 'PUT',
      url: `/v1/groups/${group}/expenses/${created.id}`,
      headers: { authorization: 'Bearer test', 'idempotency-key': 'edit-del-00000001' },
      payload: body,
    });
    expect(editDeleted.statusCode).toBe(409);
    expect(editDeleted.json().code).toBe('EXPENSE_DELETED');

    // History still includes the deleted expense; balances exclude it.
    const history = (await list()).json().items;
    expect(history).toHaveLength(1);
    expect(history[0].deletedAt).toBeTruthy();
    const balances = (await app.inject({
      method: 'GET',
      url: `/v1/groups/${group}/balances`,
      headers: { authorization: 'Bearer test' },
    })).json();
    expect(balances.balances).toEqual([]);
  });

  it('locks expenses once a later pending or confirmed settlement exists in the circle', async () => {
    const created = (await post()).json();

    // Create a pending settlement after the expense.
    const settlement = await app.inject({
      method: 'POST',
      url: `/v1/groups/${group}/settlements`,
      headers: { authorization: 'Bearer test', 'idempotency-key': 'settle-lock-000001' },
      payload: { toUserId: payer, amountMinor: '100' },
    });
    expect(settlement.statusCode).toBe(201);

    // Listing marks the expense as locked.
    expect((await list()).json().items[0].locked).toBe(true);

    const editLocked = await app.inject({
      method: 'PUT',
      url: `/v1/groups/${group}/expenses/${created.id}`,
      headers: { authorization: 'Bearer test', 'idempotency-key': 'edit-locked-000001' },
      payload: body,
    });
    expect(editLocked.statusCode).toBe(409);
    expect(editLocked.json().code).toBe('EXPENSE_LOCKED');

    const delLocked = await app.inject({
      method: 'DELETE',
      url: `/v1/groups/${group}/expenses/${created.id}`,
      headers: { authorization: 'Bearer test', 'idempotency-key': 'del-locked-0000001' },
    });
    expect(delLocked.statusCode).toBe(409);
    expect(delLocked.json().code).toBe('EXPENSE_LOCKED');

    // A newer expense created after the settlement is NOT locked by that earlier settlement.
    const newer = (await post('newer-expense-key-01')).json();
    expect(newer.locked).toBe(false);
    const newerDel = await app.inject({
      method: 'DELETE',
      url: `/v1/groups/${group}/expenses/${newer.id}`,
      headers: { authorization: 'Bearer test', 'idempotency-key': 'del-newer-00000001' },
    });
    expect(newerDel.statusCode).toBe(200);
  });

  it('unlocks an expense after its only pending settlement is cancelled', async () => {
    const created = (await post()).json();
    const pending = await app.inject({
      method: 'POST',
      url: `/v1/groups/${group}/settlements`,
      headers: { authorization: 'Bearer test', 'idempotency-key': 'settlement-cancel-lock-01' },
      payload: { toUserId: payer, amountMinor: '100' },
    });
    const settlement = pending.json();

    expect((await app.inject({
      method: 'POST',
      url: `/v1/groups/${group}/settlements/${settlement.id}/cancel`,
      headers: { authorization: 'Bearer test' },
    })).statusCode).toBe(204);
    expect((await app.inject({
      method: 'PUT',
      url: `/v1/groups/${group}/expenses/${created.id}`,
      headers: { authorization: 'Bearer test', 'idempotency-key': 'edit-after-cancel-001' },
      payload: { ...body, description: 'Corrected after cancellation' },
    })).json()).toMatchObject({ description: 'Corrected after cancellation', locked: false });
  });
});
