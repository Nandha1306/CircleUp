import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import {
  BalanceError,
  calculateBalances,
  type LedgerExpense,
  type LedgerSettlement,
} from './balances.js';
import { ExpenseError } from './errors.js';
import { assertEnabled, lockLedger, queueExpenseEvent } from './repository.js';
import { normalizedId } from './split.js';
import type { PolicyContext } from './policies.js';

/** A repayment from one member to another; it counts only after the receiver confirms it. */
export type Settlement = {
  id: string;
  fromUserId: string;
  toUserId: string;
  amountMinor: string;
  status: 'pending' | 'confirmed' | 'cancelled' | 'rejected';
};

/** What the payer sends to record a repayment. */
export type SettlementInput = { toUserId: string; amountMinor: string };

/** What the receiver submits when the payer has left the circle. */
export type ReceivedSettlementInput = { fromUserId: string; amountMinor: string };

/** Accept exactly a receiver id and a positive whole amount in minor units. */
export function parseSettlement(value: unknown): SettlementInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ExpenseError(400, 'INVALID_SETTLEMENT');
  }

  const body = value as Record<string, unknown>;

  if (
    Object.keys(body).length !== 2 ||
    !('toUserId' in body) ||
    !('amountMinor' in body) ||
    typeof body.amountMinor !== 'string' ||
    body.amountMinor.length > 18 ||
    !/^[1-9][0-9]{0,17}$/.test(body.amountMinor) ||
    /[^0-9]/.test(body.amountMinor)
  ) {
    throw new ExpenseError(400, 'INVALID_SETTLEMENT');
  }

  return { toUserId: normalizedId(body.toUserId), amountMinor: body.amountMinor };
}

/** Accept exactly a departed payer id and a positive amount in minor units. */
export function parseReceivedSettlement(value: unknown): ReceivedSettlementInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ExpenseError(400, 'INVALID_SETTLEMENT');
  }

  const body = value as Record<string, unknown>;

  if (
    Object.keys(body).length !== 2 ||
    !('fromUserId' in body) ||
    !('amountMinor' in body) ||
    typeof body.amountMinor !== 'string' ||
    body.amountMinor.length > 18 ||
    !/^[1-9][0-9]{0,17}$/.test(body.amountMinor)
  ) {
    throw new ExpenseError(400, 'INVALID_SETTLEMENT');
  }

  return { fromUserId: normalizedId(body.fromUserId), amountMinor: body.amountMinor };
}

/** A settlement as the database returns it. */
type SettlementRow = {
  id: string;
  from_user_id: string;
  to_user_id: string;
  amount_minor: string;
  currency: string;
  status: Settlement['status'];
  region: string | null;
  organization_id: string | null;
};

/** Convert a database row into the API shape. */
function settlementView(row: SettlementRow): Settlement {
  return {
    id: row.id,
    fromUserId: row.from_user_id,
    toUserId: row.to_user_id,
    amountMinor: row.amount_minor,
    status: row.status,
  };
}

/** Fail if Groups did not give a three-letter currency code. */
function checkedCurrency(currency: string) {
  if (typeof currency !== 'string' || currency.length !== 3 || !/^[A-Z]{3}$/.test(currency)) {
    throw new ExpenseError(503, 'GROUP_CURRENCY_UNAVAILABLE');
  }
}

/** Group-bound keyset pages keep a growing payment history bounded. */
export async function listSettlements(
  pool: pg.Pool,
  groupId: string,
  currency: string,
  limit: number,
  cursor?: string,
  context: PolicyContext = {},
) {
  checkedCurrency(currency);
  let position: { id: string; createdAt: string } | undefined;

  if (cursor !== undefined) {
    try {
      if (cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw Error();
      const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));

      if (
        !value ||
        value.kind !== 'settlements' ||
        value.groupId !== groupId ||
        normalizedId(value.id) !== value.id ||
        typeof value.createdAt !== 'string' ||
        new Date(value.createdAt).toISOString() !== value.createdAt
      ) {
        throw Error();
      }

      position = value;
    } catch {
      throw new ExpenseError(400, 'INVALID_CURSOR');
    }
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await assertEnabled(client, context);

    const {
      rows: [ledger],
    } = await client.query('SELECT currency FROM expense_ledgers WHERE group_id=$1', [groupId]);

    if (ledger && ledger.currency !== currency) {
      throw new ExpenseError(503, 'GROUP_CURRENCY_UNAVAILABLE');
    }

    const { rows } = await client.query<SettlementRow & { created_at: Date }>(
      `SELECT id,from_user_id,to_user_id,amount_minor,status,created_at
        FROM expense_settlements WHERE group_id=$1
        AND ($2::timestamptz IS NULL OR (created_at,id)<($2::timestamptz,$3::uuid))
        ORDER BY created_at DESC,id DESC LIMIT $4`,
      [groupId, position?.createdAt ?? null, position?.id ?? null, limit + 1],
    );

    const page = rows.slice(0, limit);
    const last = page.at(-1);

    const nextCursor =
      rows.length > limit && last
        ? Buffer.from(
            JSON.stringify({
              kind: 'settlements',
              groupId,
              createdAt: last.created_at.toISOString(),
              id: last.id,
            }),
          ).toString('base64url')
        : undefined;

    await client.query('COMMIT');

    return { items: page.map(settlementView), ...(nextCursor ? { nextCursor } : {}) };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Read the balance from the caller's transaction, including its policy check. */
export async function readBalances(
  client: pg.PoolClient,
  groupId: string,
  currency: string,
  context: PolicyContext = {},
) {
  checkedCurrency(currency);
  try {
    await assertEnabled(client, context);

    const {
      rows: [ledger],
    } = await client.query('SELECT currency FROM expense_ledgers WHERE group_id=$1', [groupId]);

    if (ledger && ledger.currency !== currency) {
      throw new ExpenseError(503, 'GROUP_CURRENCY_UNAVAILABLE');
    }

    const { rows: expenses } = await client.query<{
      id: string;
      payer_id: string;
      total_minor: string;
      currency: string;
    }>(
      'SELECT id,payer_id,total_minor,currency FROM expenses WHERE group_id=$1 AND deleted_at IS NULL',
      [groupId],
    );

    const { rows: shares } = await client.query<{
      expense_id: string;
      user_id: string;
      amount_minor: string;
    }>(
      'SELECT s.expense_id,s.user_id,s.amount_minor FROM expense_shares s JOIN expenses e ON e.id=s.expense_id WHERE e.group_id=$1 AND e.deleted_at IS NULL',
      [groupId],
    );

    const byExpense = new Map<string, LedgerExpense['shares'][number][]>();

    for (const share of shares) {
      const list = byExpense.get(share.expense_id) ?? [];

      list.push({ userId: share.user_id, amountMinor: share.amount_minor });
      byExpense.set(share.expense_id, list);
    }

    const ledgerExpenses: LedgerExpense[] = expenses.map(row => ({
      id: row.id,
      payerId: row.payer_id,
      totalMinor: row.total_minor,
      currency: row.currency,
      shares: byExpense.get(row.id) ?? [],
    }));

    const { rows: settlements } = await client.query<SettlementRow>(
      "SELECT * FROM expense_settlements WHERE group_id=$1 AND status='confirmed'",
      [groupId],
    );

    const ledgerSettlements: LedgerSettlement[] = settlements.map(settlementView);
    return calculateBalances(currency, ledgerExpenses, ledgerSettlements);
  } catch (error) {
    if (error instanceof BalanceError) throw new ExpenseError(503, 'EXPENSES_UNAVAILABLE');
    throw error;
  }
}

/** Read a consistent snapshot for the balance screen. */
export async function getBalances(
  pool: pg.Pool,
  groupId: string,
  currency: string,
  context: PolicyContext = {},
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    const result = await readBalances(client, groupId, currency, context);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Record a pending repayment once per idempotency key. */
export async function createSettlement(
  pool: pg.Pool,
  args: {
    groupId: string;
    actorId: string;
    key: string;
    input: SettlementInput;
    currency: string;
    policyContext?: PolicyContext;
    requestId?: string;
    departedRecipient?: boolean;
  },
): Promise<Settlement> {
  const { groupId, actorId, key, input, currency } = args;
  if (actorId === input.toUserId) throw new ExpenseError(400, 'SELF_SETTLEMENT');
  const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await assertEnabled(client, args.policyContext);
    await lockLedger(client, groupId, currency);

    const {
      rows: [existing],
    } = await client.query<SettlementRow & { fingerprint: string }>(
      'SELECT * FROM expense_settlements WHERE group_id=$1 AND from_user_id=$2 AND idempotency_key=$3',
      [groupId, actorId, key],
    );

    if (existing) {
      if (existing.fingerprint !== fingerprint) throw new ExpenseError(409, 'IDEMPOTENCY_CONFLICT');
      await client.query('COMMIT');

      return settlementView(existing);
    }

    const hasPending = args.departedRecipient
      ? false
      : Boolean(
          (
            await client.query(
              `SELECT 1 FROM expense_settlements
               WHERE group_id=$1 AND currency=$2 AND from_user_id=$3 AND to_user_id=$4
                 AND status='pending'
               LIMIT 1`,
              [groupId, currency, actorId, input.toUserId],
            )
          ).rowCount,
        );

    if (args.departedRecipient || hasPending) {
      const balances = await readBalances(client, groupId, currency, args.policyContext);
      const reserved = await reservedSettlementAmounts(client, groupId, actorId, input.toUserId);
      assertOwedAmount(balances, actorId, input.toUserId, input.amountMinor, reserved.from, reserved.to);
    }

    const {
      rows: [row],
    } = await client.query<SettlementRow>(
      `INSERT INTO expense_settlements(
         id,group_id,currency,from_user_id,to_user_id,amount_minor,idempotency_key,fingerprint,
         region,organization_id
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [
        randomUUID(),
        groupId,
        currency,
        actorId,
        input.toUserId,
        input.amountMinor,
        key,
        fingerprint,
        args.policyContext?.region ?? null,
        args.policyContext?.organizationId ?? null,
      ],
    );

    await queueExpenseEvent(client, 'settlement.created', groupId, { settlementId: row.id, actorId }, args.requestId);
    await client.query('COMMIT');

    return settlementView(row);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Check both sides of the ledger before accepting a payment from a departed person. */
function assertOwedAmount(
  balances: Awaited<ReturnType<typeof readBalances>>,
  fromUserId: string,
  toUserId: string,
  amountMinor: string,
  reservedFrom = 0n,
  reservedTo = 0n,
) {
  const net = new Map(balances.balances.map(row => [row.userId, BigInt(row.netMinor)]));
  const debt = net.get(fromUserId) ?? 0n;
  const credit = net.get(toUserId) ?? 0n;
  const amount = BigInt(amountMinor);

  if (
    debt >= 0n || credit <= 0n || amount > -debt - reservedFrom ||
    amount > credit - reservedTo
  ) {
    throw new ExpenseError(409, 'SETTLEMENT_BALANCE_EXCEEDED');
  }
}

/** Pending records reserve money until a recipient confirms or the payment closes. */
async function reservedSettlementAmounts(
  client: pg.PoolClient,
  groupId: string,
  fromUserId: string,
  toUserId: string,
) {
  const {
    rows: [row],
  } = await client.query<{ from_minor: string; to_minor: string }>(
    `SELECT
       COALESCE(sum(amount_minor) FILTER (WHERE from_user_id=$2),0)::text AS from_minor,
       COALESCE(sum(amount_minor) FILTER (WHERE to_user_id=$3),0)::text AS to_minor
     FROM expense_settlements
     WHERE group_id=$1 AND status='pending'`,
    [groupId, fromUserId, toUserId],
  );

  return { from: BigInt(row.from_minor), to: BigInt(row.to_minor) };
}

/** Record a payment the active creditor already received from a departed debtor. */
export async function receiveSettlement(
  pool: pg.Pool,
  args: {
    groupId: string;
    actorId: string;
    key: string;
    input: ReceivedSettlementInput;
    currency: string;
    policyContext?: PolicyContext;
    requestId: string;
  },
): Promise<Settlement> {
  const { groupId, actorId, key, input, currency } = args;
  if (actorId === input.fromUserId) throw new ExpenseError(400, 'SELF_SETTLEMENT');
  const fingerprint = createHash('sha256')
    .update(JSON.stringify({ ...input, toUserId: actorId }))
    .digest('hex');
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await assertEnabled(client, args.policyContext);
    await lockLedger(client, groupId, currency);

    const {
      rows: [existing],
    } = await client.query<SettlementRow & { fingerprint: string }>(
      'SELECT * FROM expense_settlements WHERE group_id=$1 AND from_user_id=$2 AND idempotency_key=$3',
      [groupId, input.fromUserId, key],
    );

    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new ExpenseError(409, 'IDEMPOTENCY_CONFLICT');
      }

      await client.query('COMMIT');
      return settlementView(existing);
    }

    const balances = await readBalances(client, groupId, currency, args.policyContext);
    const reserved = await reservedSettlementAmounts(client, groupId, input.fromUserId, actorId);
    assertOwedAmount(balances, input.fromUserId, actorId, input.amountMinor, reserved.from, reserved.to);

    const {
      rows: [row],
    } = await client.query<SettlementRow>(
      `INSERT INTO expense_settlements(
         id,group_id,currency,from_user_id,to_user_id,amount_minor,status,confirmed_at,
         idempotency_key,fingerprint,region,organization_id
       ) VALUES ($1,$2,$3,$4,$5,$6,'confirmed',clock_timestamp(),$7,$8,$9,$10) RETURNING *`,
      [
        randomUUID(),
        groupId,
        currency,
        input.fromUserId,
        actorId,
        input.amountMinor,
        key,
        fingerprint,
        args.policyContext?.region ?? null,
        args.policyContext?.organizationId ?? null,
      ],
    );

    await queueExpenseEvent(
      client,
      'settlement.created',
      groupId,
      { settlementId: row.id, actorId },
      args.requestId,
    );
    await client.query('COMMIT');

    return settlementView(row);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Let the receiver confirm a repayment and publish the event in the same transaction. */
export async function confirmSettlement(
  pool: pg.Pool,
  args: {
    groupId: string;
    actorId: string;
    settlementId: string;
    key: string;
    currency?: string;
    requestId: string;
    policyContext?: PolicyContext;
    departedReceiver?: boolean;
  },
): Promise<Settlement> {
  const { groupId, actorId, settlementId, key, requestId } = args;
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Current members are checked before resource lookup, including unknown payment ids.
    if (!args.departedReceiver) await assertEnabled(client, args.policyContext ?? {});

    // Do not create a ledger for a nonexistent settlement.
    const {
      rows: [ledger],
    } = await client.query('SELECT currency FROM expense_ledgers WHERE group_id=$1 FOR UPDATE', [
      groupId,
    ]);

    if (!ledger) throw new ExpenseError(404, 'SETTLEMENT_NOT_FOUND');
    checkedCurrency(ledger.currency);

    const {
      rows: [row],
    } = await client.query<SettlementRow>(
      'SELECT * FROM expense_settlements WHERE group_id=$1 AND id=$2 FOR UPDATE',
      [groupId, settlementId],
    );

    if (!row) throw new ExpenseError(404, 'SETTLEMENT_NOT_FOUND');

    // Only the person being paid can confirm.
    if (row.to_user_id !== actorId) throw new ExpenseError(403, 'SETTLEMENT_ACCESS_DENIED');

    // A departed receiver has no current membership scope, so use the payment's saved one.
    if (args.departedReceiver) {
      if (!row.region) throw new ExpenseError(503, 'GROUP_POLICY_CONTEXT_UNAVAILABLE');

      await assertEnabled(client, {
        region: row.region,
        organizationId: row.organization_id ?? undefined,
      });
    }
    if (args.currency && ledger.currency !== args.currency) {
      throw new ExpenseError(409, 'GROUP_CURRENCY_CHANGED');
    }
    if (row.currency !== ledger.currency) throw new ExpenseError(409, 'GROUP_CURRENCY_CHANGED');
    if (row.status !== 'pending' && row.status !== 'confirmed') {
      throw new ExpenseError(409, 'SETTLEMENT_CLOSED');
    }

    const {
      rows: [receipt],
    } = await client.query<{ settlement_id: string }>(
      'SELECT settlement_id FROM expense_confirmation_receipts WHERE group_id=$1 AND recipient_id=$2 AND idempotency_key=$3',
      [groupId, actorId, key],
    );

    if (receipt && receipt.settlement_id !== settlementId) {
      throw new ExpenseError(409, 'IDEMPOTENCY_CONFLICT');
    }

    if (!receipt) {
      await client.query(
        'INSERT INTO expense_confirmation_receipts(group_id,recipient_id,idempotency_key,settlement_id) VALUES ($1,$2,$3,$4)',
        [groupId, actorId, key, settlementId],
      );
    }

    // Confirming twice succeeds but changes nothing and sends no second event.
    if (row.status === 'confirmed') {
      await client.query('COMMIT');
      return settlementView(row);
    }

    const {
      rows: [confirmed],
    } = await client.query<SettlementRow & { confirmed_at: Date }>(
      "UPDATE expense_settlements SET status='confirmed',confirmed_at=clock_timestamp() WHERE id=$1 RETURNING *",
      [settlementId],
    );

    const eventId = randomUUID();

    const event = {
      id: eventId,
      type: 'settlement.confirmed',
      version: 1,
      source: 'expenses',
      occurredAt: confirmed.confirmed_at.toISOString(),
      subject: groupId,
      requestId,
      data: { groupId, settlementId, actorId, payerId: confirmed.from_user_id },
    };

    await client.query('INSERT INTO expense_event_outbox(id,payload) VALUES ($1,$2)', [
      eventId,
      event,
    ]);

    await client.query('COMMIT');

    return settlementView(confirmed);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Cancel or reject one pending payment once; the ledger lock decides races with confirmation. */
export async function closeSettlement(
  pool: pg.Pool,
  args: {
    groupId: string;
    actorId: string;
    settlementId: string;
    action: 'cancel' | 'reject';
    currency: string;
    policyContext?: PolicyContext;
    requestId: string;
  },
): Promise<Settlement> {
  const { groupId, actorId, settlementId, action } = args;
  const closedStatus = action === 'cancel' ? 'cancelled' : 'rejected';
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const {
      rows: [ledger],
    } = await client.query('SELECT currency FROM expense_ledgers WHERE group_id=$1 FOR UPDATE', [
      groupId,
    ]);

    if (!ledger) throw new ExpenseError(404, 'SETTLEMENT_NOT_FOUND');
    if (ledger.currency !== args.currency) throw new ExpenseError(409, 'GROUP_CURRENCY_CHANGED');
    await assertEnabled(client, args.policyContext);

    const {
      rows: [row],
    } = await client.query<SettlementRow>(
      'SELECT * FROM expense_settlements WHERE group_id=$1 AND id=$2 FOR UPDATE',
      [groupId, settlementId],
    );

    if (!row) throw new ExpenseError(404, 'SETTLEMENT_NOT_FOUND');
    const ownsPayment = action === 'cancel'
      ? row.from_user_id === actorId
      : row.to_user_id === actorId;
    if (!ownsPayment) throw new ExpenseError(403, 'SETTLEMENT_ACCESS_DENIED');

    if (row.status === closedStatus) {
      await client.query('COMMIT');
      return settlementView(row);
    }
    if (row.status !== 'pending') throw new ExpenseError(409, 'SETTLEMENT_CLOSED');

    const {
      rows: [closed],
    } = await client.query<SettlementRow>(
      `UPDATE expense_settlements
          SET status=$2,closed_at=clock_timestamp(),closed_by=$3
        WHERE id=$1 RETURNING *`,
      [settlementId, closedStatus, actorId],
    );
    await queueExpenseEvent(
      client,
      'settlement.cancelled',
      groupId,
      { settlementId, actorId },
      args.requestId,
    );
    await client.query('COMMIT');

    return settlementView(closed);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
