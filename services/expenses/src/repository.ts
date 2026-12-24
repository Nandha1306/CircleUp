import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { ExpenseError } from './errors.js';
import { normalizedId, type ExpenseInput, type Share } from './split.js';
import { resolvePolicy, type PolicyContext } from './policies.js';

export type Expense = {
  id: string;
  description: string;
  payerId: string;
  totalMinor: string;
  currency: string;
  shares: Share[];
  createdAt: string;
};

type ExpenseRow = {
  id: string;
  description: string;
  payer_id: string;
  total_minor: string;
  currency: string;
  created_at: Date;
};

export async function assertEnabled(db: pg.PoolClient, context: PolicyContext = {}) {
  if (!(await resolvePolicy(db, context)).enabled) throw new ExpenseError(403, 'EXPENSES_DISABLED');
}

export async function lockLedger(client: pg.PoolClient, groupId: string, currency: string) {
  if (typeof currency !== 'string' || currency.length !== 3 || !/^[A-Z]{3}$/.test(currency)) throw new ExpenseError(503, 'GROUP_CURRENCY_UNAVAILABLE');
  await client.query(
    'INSERT INTO expense_ledgers(group_id,currency) VALUES ($1,$2) ON CONFLICT DO NOTHING',
    [groupId, currency],
  );
  const { rows: [ledger] } = await client.query(
    'SELECT currency FROM expense_ledgers WHERE group_id=$1 FOR UPDATE', [groupId],
  );
  if (ledger.currency !== currency) throw new ExpenseError(409, 'GROUP_CURRENCY_CHANGED');
}
async function views(db: pg.Pool | pg.PoolClient, rows: ExpenseRow[]): Promise<Expense[]> {
  if (!rows.length) return [];
  const { rows: shares } = await db.query<{ expense_id: string; user_id: string; amount_minor: string }>(
    `SELECT expense_id, user_id, amount_minor FROM expense_shares
      WHERE expense_id = ANY($1::uuid[]) ORDER BY user_id`,
    [rows.map(row => row.id)],
  );
  const byExpense = new Map<string, Share[]>();
  for (const share of shares) {
    const list = byExpense.get(share.expense_id) ?? [];
    list.push({ userId: share.user_id, amountMinor: share.amount_minor });
    byExpense.set(share.expense_id, list);
  }
  return rows.map(row => ({
    id: row.id,
    description: row.description,
    payerId: row.payer_id,
    totalMinor: row.total_minor,
    currency: row.currency,
    shares: byExpense.get(row.id) ?? [],
    createdAt: row.created_at.toISOString(),
  }));
}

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
  },
): Promise<Expense> {
  const { groupId, actorId, key, input, shares, currency, requestId } = args;
  if (typeof currency !== 'string' || currency.length !== 3 || !/^[A-Z]{3}$/.test(currency)) throw new ExpenseError(503, 'GROUP_CURRENCY_UNAVAILABLE');
  const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await assertEnabled(client, args.policyContext);
    await lockLedger(client, groupId, currency);
    const { rows: [existing] } = await client.query<ExpenseRow & { fingerprint: string }>(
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
    const { rows: [row] } = await client.query<ExpenseRow>(
      `INSERT INTO expenses(id,group_id,actor_id,payer_id,description,total_minor,currency,idempotency_key,fingerprint)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [id, groupId, actorId, input.payerId, input.description, input.totalMinor, currency, key, fingerprint],
    );
    for (const share of shares) {
      await client.query(
        'INSERT INTO expense_shares(expense_id,user_id,amount_minor) VALUES ($1,$2,$3)',
        [id, share.userId, share.amountMinor],
      );
    }
    const eventId = randomUUID();
    const event = {
      id: eventId, type: 'expense.created', version: 1, source: 'expenses',
      occurredAt: row.created_at.toISOString(), subject: groupId, requestId,
      data: { groupId, expenseId: id },
    };
    await client.query('INSERT INTO expense_event_outbox(id,payload) VALUES ($1,$2)', [eventId, event]);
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

type Cursor = { groupId: string; createdAt: string; id: string };

function decodeCursor(cursor: string, groupId: string): Cursor {
  try {
    if (cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw Error();
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Cursor;
    if (!value || value.groupId !== groupId || normalizedId(value.id) !== value.id ||
        typeof value.createdAt !== 'string' || new Date(value.createdAt).toISOString() !== value.createdAt) {
      throw Error();
    }
    return value;
  } catch {
    throw new ExpenseError(400, 'INVALID_CURSOR');
  }
}

export async function listExpenses(
  pool: pg.Pool, groupId: string, limit: number, cursor?: string, context: PolicyContext = {},
) {
  const position = cursor === undefined ? undefined : decodeCursor(cursor, groupId);
  const client = await pool.connect();
  try {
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
    const nextCursor = rows.length > limit && last
      ? Buffer.from(JSON.stringify({ groupId, createdAt: last.created_at.toISOString(), id: last.id })).toString('base64url')
      : undefined;
    const result = { items: await views(client, page), ...(nextCursor ? { nextCursor } : {}) };
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
