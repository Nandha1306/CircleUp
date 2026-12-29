import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { ExpenseError } from './errors.js';
import { normalizedId, type ExpenseInput, type Share } from './split.js';
import { resolvePolicy, type PolicyContext } from './policies.js';

/** An expense as the API returns it; money is in minor units (paise, cents) as strings. */
export type Expense = {
  id: string;
  actorId: string;
  description: string;
  payerId: string;
  totalMinor: string;
  currency: string;
  shares: Share[];
  split?: ExpenseInput['split'];
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  locked: boolean;
};

/** The same expense as the database returns it. */
type ExpenseRow = {
  id: string;
  actor_id: string;
  description: string;
  payer_id: string;
  total_minor: string;
  split: ExpenseInput['split'] | null;
  currency: string;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
};

/** Refuse the request if policy has switched expenses off for this group. */
export async function assertEnabled(db: pg.PoolClient, context: PolicyContext = {}) {
  if (!(await resolvePolicy(db, context)).enabled) throw new ExpenseError(403, 'EXPENSES_DISABLED');
}

/** Create or lock the group's ledger row, so money changes for one group happen one at a time. */
export async function lockLedger(client: pg.PoolClient, groupId: string, currency: string) {
  if (typeof currency !== 'string' || currency.length !== 3 || !/^[A-Z]{3}$/.test(currency)) {
    throw new ExpenseError(503, 'GROUP_CURRENCY_UNAVAILABLE');
  }

  await client.query(
    'INSERT INTO expense_ledgers(group_id,currency) VALUES ($1,$2) ON CONFLICT DO NOTHING',
    [groupId, currency],
  );

  const {
    rows: [ledger],
  } = await client.query('SELECT currency FROM expense_ledgers WHERE group_id=$1 FOR UPDATE', [
    groupId,
  ]);

  // A ledger never mixes currencies.
  if (ledger.currency !== currency) throw new ExpenseError(409, 'GROUP_CURRENCY_CHANGED');
}

/** Attach each expense's shares and lock status in batched queries. */
async function views(db: pg.Pool | pg.PoolClient, rows: ExpenseRow[]): Promise<Expense[]> {
  if (!rows.length) return [];

  const expenseIds = rows.map(row => row.id);
  const { rows: shares } = await db.query<{
    expense_id: string;
    user_id: string;
    amount_minor: string;
  }>(
    `SELECT expense_id, user_id, amount_minor FROM expense_shares
      WHERE expense_id = ANY($1::uuid[]) ORDER BY user_id`,
    [expenseIds],
  );

  const { rows: lockedRows } = await db.query<{ id: string }>(
    `SELECT e.id
       FROM expenses e
      WHERE e.id = ANY($1::uuid[])
        AND EXISTS (
          SELECT 1
            FROM expense_settlements s
           WHERE s.group_id = e.group_id
             AND s.status IN ('pending', 'confirmed')
             AND s.created_at >= e.created_at
        )`,
    [expenseIds],
  );

  const lockedIds = new Set(lockedRows.map(row => row.id));
  const byExpense = new Map<string, Share[]>();

  for (const share of shares) {
    const list = byExpense.get(share.expense_id) ?? [];

    list.push({ userId: share.user_id, amountMinor: share.amount_minor });
    byExpense.set(share.expense_id, list);
  }

  return rows.map(row => ({
    id: row.id,
    actorId: row.actor_id,
    description: row.description,
    payerId: row.payer_id,
    totalMinor: row.total_minor,
    currency: row.currency,
    shares: byExpense.get(row.id) ?? [],
    ...(row.split ? { split: row.split } : {}),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    deletedAt: row.deleted_at ? row.deleted_at.toISOString() : null,
    locked: lockedIds.has(row.id),
  }));
}

/** Record an expense, its shares and its event once per idempotency key. */
export async function createExpense(
  pool: pg.Pool,
  args: {
    groupId: string;
    actorId: string;
    key: string;
    input: ExpenseInput;
    shares: Share[];
    currency: string;
    requestId: string;
    policyContext?: PolicyContext;
    operation?: 'teacher-split';
  },
): Promise<Expense> {
  const { groupId, actorId, key, input, shares, currency, requestId } = args;

  if (typeof currency !== 'string' || currency.length !== 3 || !/^[A-Z]{3}$/.test(currency)) {
    throw new ExpenseError(503, 'GROUP_CURRENCY_UNAVAILABLE');
  }

  // Fingerprint of the input, so a reused key with different data is rejected.
  const fingerprint = createHash('sha256')
    .update(JSON.stringify(args.operation ? { operation: args.operation, input } : input))
    .digest('hex');
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await assertEnabled(client, args.policyContext);
    await lockLedger(client, groupId, currency);

    const {
      rows: [existing],
    } = await client.query<ExpenseRow & { fingerprint: string }>(
      'SELECT * FROM expenses WHERE group_id=$1 AND actor_id=$2 AND idempotency_key=$3',
      [groupId, actorId, key],
    );

    if (existing) {
      if (existing.fingerprint !== fingerprint) throw new ExpenseError(409, 'IDEMPOTENCY_CONFLICT');
      const [result] = await views(client, [existing]);

      await client.query('COMMIT');

      return result;
    }

    const id = randomUUID();

    const {
      rows: [row],
    } = await client.query<ExpenseRow>(
      `INSERT INTO expenses(id,group_id,actor_id,payer_id,description,total_minor,currency,split,idempotency_key,fingerprint)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [
        id,
        groupId,
        actorId,
        input.payerId,
        input.description,
        input.totalMinor,
        currency,
        input.split,
        key,
        fingerprint,
      ],
    );

    for (const share of shares) {
      await client.query(
        'INSERT INTO expense_shares(expense_id,user_id,amount_minor) VALUES ($1,$2,$3)',
        [id, share.userId, share.amountMinor],
      );
    }

    const eventId = randomUUID();

    const event = {
      id: eventId,
      type: 'expense.created',
      version: 1,
      source: 'expenses',
      occurredAt: row.created_at.toISOString(),
      subject: groupId,
      requestId,
      data: { groupId, expenseId: id, actorId },
    };

    await client.query('INSERT INTO expense_event_outbox(id,payload) VALUES ($1,$2)', [
      eventId,
      event,
    ]);

    const [result] = await views(client, [row]);

    await client.query('COMMIT');

    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Read current participants so the route can distinguish a departed share during an edit. */
export async function expenseParticipantIds(
  pool: pg.Pool,
  groupId: string,
  expenseId: string,
): Promise<string[]> {
  const {
    rows: [expense],
  } = await pool.query<{ payer_id: string }>(
    'SELECT payer_id FROM expenses WHERE group_id=$1 AND id=$2',
    [groupId, expenseId],
  );

  if (!expense) throw new ExpenseError(404, 'EXPENSE_NOT_FOUND');

  const { rows } = await pool.query<{ user_id: string }>(
    'SELECT user_id FROM expense_shares WHERE expense_id=$1',
    [expenseId],
  );

  return [...new Set([expense.payer_id, ...rows.map(row => row.user_id)])];
}

/** Reject mutation if any pending or confirmed settlement exists at or after the expense. */
async function assertUnlocked(client: pg.PoolClient, groupId: string, expenseCreatedAt: Date) {
  const { rowCount } = await client.query(
    `SELECT 1 FROM expense_settlements
      WHERE group_id=$1 AND status IN ('pending','confirmed') AND created_at >= $2
      LIMIT 1`,
    [groupId, expenseCreatedAt],
  );

  if (rowCount) throw new ExpenseError(409, 'EXPENSE_LOCKED');
}

/** Check creator/owner permission and replay an idempotent edit/delete receipt when matching. */
async function readMutationReceipt(
  client: pg.PoolClient,
  args: {
    groupId: string;
    actorId: string;
    key: string;
    action: 'edit' | 'delete';
    expenseId: string;
    fingerprint: string;
  },
): Promise<Expense | undefined> {
  const {
    rows: [receipt],
  } = await client.query<{
    action: string;
    expense_id: string;
    fingerprint: string;
    response: Expense;
  }>(
    `SELECT action, expense_id, fingerprint, response
       FROM expense_mutation_receipts
      WHERE group_id=$1 AND actor_id=$2 AND idempotency_key=$3`,
    [args.groupId, args.actorId, args.key],
  );

  if (!receipt) return undefined;

  if (
    receipt.action !== args.action ||
    receipt.expense_id !== args.expenseId ||
    receipt.fingerprint !== args.fingerprint
  ) {
    throw new ExpenseError(409, 'IDEMPOTENCY_CONFLICT');
  }

  return receipt.response;
}

/** Edit an unlocked, non-deleted expense as its creator or the circle owner. */
export async function editExpense(
  pool: pg.Pool,
  args: {
    groupId: string;
    expenseId: string;
    actorId: string;
    role: number;
    key: string;
    input: ExpenseInput;
    shares: Share[];
    currency: string;
    policyContext?: PolicyContext;
    requestId?: string;
    departedUserIds?: string[];
  },
): Promise<Expense> {
  const { groupId, expenseId, actorId, role, key, input, shares, currency } = args;
  const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await assertEnabled(client, args.policyContext);
    await lockLedger(client, groupId, currency);

    const {
      rows: [existing],
    } = await client.query<ExpenseRow>(
      'SELECT * FROM expenses WHERE group_id=$1 AND id=$2 FOR UPDATE',
      [groupId, expenseId],
    );

    if (!existing) throw new ExpenseError(404, 'EXPENSE_NOT_FOUND');

    if (existing.actor_id !== actorId && role !== 2) {
      throw new ExpenseError(403, 'EXPENSE_ACCESS_DENIED');
    }

    const replay = await readMutationReceipt(client, {
      groupId,
      actorId,
      key,
      action: 'edit',
      expenseId,
      fingerprint,
    });

    if (replay) {
      await client.query('COMMIT');
      return replay;
    }

    if (existing.deleted_at) throw new ExpenseError(409, 'EXPENSE_DELETED');
    await assertUnlocked(client, groupId, existing.created_at);

    if (args.departedUserIds?.length) {
      const { rows: oldShares } = await client.query<{ user_id: string; amount_minor: string }>(
        'SELECT user_id,amount_minor FROM expense_shares WHERE expense_id=$1',
        [expenseId],
      );
      const previous = new Map(oldShares.map(share => [share.user_id, BigInt(share.amount_minor)]));
      const next = new Map(shares.map(share => [share.userId, BigInt(share.amountMinor)]));

      for (const userId of args.departedUserIds) {
        if (
          (userId !== existing.payer_id && !previous.has(userId)) ||
          (input.payerId === userId && existing.payer_id !== userId) ||
          (next.get(userId) ?? 0n) > (previous.get(userId) ?? 0n)
        ) {
          throw new ExpenseError(409, 'PAST_MEMBER_SHARE');
        }
      }
    }

    const {
      rows: [updated],
    } = await client.query<ExpenseRow>(
      `UPDATE expenses
          SET payer_id=$2,
              description=$3,
              total_minor=$4,
              split=$5,
              updated_at=clock_timestamp()
        WHERE id=$1
        RETURNING *`,
      [expenseId, input.payerId, input.description, input.totalMinor, input.split],
    );

    await client.query('DELETE FROM expense_shares WHERE expense_id=$1', [expenseId]);

    for (const share of shares) {
      await client.query(
        'INSERT INTO expense_shares(expense_id,user_id,amount_minor) VALUES ($1,$2,$3)',
        [expenseId, share.userId, share.amountMinor],
      );
    }

    const [result] = await views(client, [updated]);

    await client.query(
      `INSERT INTO expense_mutation_receipts(group_id,actor_id,idempotency_key,action,expense_id,fingerprint,response)
       VALUES ($1,$2,$3,'edit',$4,$5,$6)`,
      [groupId, actorId, key, expenseId, fingerprint, result],
    );

    await queueExpenseEvent(client, 'expense.updated', groupId, { expenseId, actorId }, args.requestId);
    await client.query('COMMIT');

    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Queue an ids-only event in the same transaction, so open screens reload after commit. */
export async function queueExpenseEvent(
  client: pg.PoolClient,
  type: 'expense.updated' | 'expense.deleted' | 'settlement.created' | 'settlement.cancelled',
  groupId: string,
  data: Record<string, string>,
  requestId: string = randomUUID(),
) {
  const id = randomUUID();

  await client.query('INSERT INTO expense_event_outbox(id,payload) VALUES ($1,$2)', [
    id,
    {
      id,
      type,
      version: 1,
      source: 'expenses',
      occurredAt: new Date().toISOString(),
      subject: groupId,
      requestId,
      data: { groupId, ...data },
    },
  ]);
}

/** Soft-delete an unlocked expense while retaining it in history. */
export async function deleteExpense(
  pool: pg.Pool,
  args: {
    groupId: string;
    expenseId: string;
    actorId: string;
    role: number;
    key: string;
    currency: string;
    policyContext?: PolicyContext;
    requestId?: string;
  },
): Promise<Expense> {
  const { groupId, expenseId, actorId, role, key, currency } = args;
  const fingerprint = createHash('sha256').update(`delete:${expenseId}`).digest('hex');
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await assertEnabled(client, args.policyContext);
    await lockLedger(client, groupId, currency);

    const {
      rows: [existing],
    } = await client.query<ExpenseRow>(
      'SELECT * FROM expenses WHERE group_id=$1 AND id=$2 FOR UPDATE',
      [groupId, expenseId],
    );

    if (!existing) throw new ExpenseError(404, 'EXPENSE_NOT_FOUND');

    if (existing.actor_id !== actorId && role !== 2) {
      throw new ExpenseError(403, 'EXPENSE_ACCESS_DENIED');
    }

    const replay = await readMutationReceipt(client, {
      groupId,
      actorId,
      key,
      action: 'delete',
      expenseId,
      fingerprint,
    });

    if (replay) {
      await client.query('COMMIT');
      return replay;
    }

    if (existing.deleted_at) throw new ExpenseError(409, 'EXPENSE_DELETED');
    await assertUnlocked(client, groupId, existing.created_at);

    const {
      rows: [deleted],
    } = await client.query<ExpenseRow>(
      `UPDATE expenses
          SET deleted_at=clock_timestamp(),
              deleted_by=$2,
              updated_at=clock_timestamp()
        WHERE id=$1
        RETURNING *`,
      [expenseId, actorId],
    );

    const [result] = await views(client, [deleted]);

    await client.query(
      `INSERT INTO expense_mutation_receipts(group_id,actor_id,idempotency_key,action,expense_id,fingerprint,response)
       VALUES ($1,$2,$3,'delete',$4,$5,$6)`,
      [groupId, actorId, key, expenseId, fingerprint, result],
    );

    await queueExpenseEvent(client, 'expense.deleted', groupId, { expenseId, actorId }, args.requestId);
    await client.query('COMMIT');

    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Position of the last expense on a page. */
type Cursor = { groupId: string; createdAt: string; id: string };

/** Decode a page cursor and reject one that was altered or belongs to another group. */
function decodeCursor(cursor: string, groupId: string): Cursor {
  try {
    if (cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw Error();
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Cursor;

    if (
      !value ||
      value.groupId !== groupId ||
      normalizedId(value.id) !== value.id ||
      typeof value.createdAt !== 'string' ||
      new Date(value.createdAt).toISOString() !== value.createdAt
    ) {
      throw Error();
    }

    return value;
  } catch {
    throw new ExpenseError(400, 'INVALID_CURSOR');
  }
}

/** One page of a group's expenses, newest first. */
export async function listExpenses(
  pool: pg.Pool,
  groupId: string,
  limit: number,
  cursor?: string,
  context: PolicyContext = {},
) {
  const position = cursor === undefined ? undefined : decodeCursor(cursor, groupId);
  const client = await pool.connect();

  try {
    // Expenses and their shares are read from the same snapshot.
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await assertEnabled(client, context);

    const { rows } = await client.query<ExpenseRow>(
      `SELECT * FROM expenses WHERE group_id=$1
        AND ($2::timestamptz IS NULL OR (created_at,id)<($2::timestamptz,$3::uuid))
        ORDER BY created_at DESC,id DESC LIMIT $4`,
      [groupId, position?.createdAt ?? null, position?.id ?? null, limit + 1],
    );

    const page = rows.slice(0, limit);
    const last = page.at(-1);

    const nextCursor =
      rows.length > limit && last
        ? Buffer.from(
            JSON.stringify({ groupId, createdAt: last.created_at.toISOString(), id: last.id }),
          ).toString('base64url')
        : undefined;

    const result = { items: await views(client, page), ...(nextCursor ? { nextCursor } : {}) };

    await client.query('COMMIT');

    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
