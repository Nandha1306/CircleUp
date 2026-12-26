import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { ExpenseError } from './errors.js';
import { assertEnabled, lockLedger } from './repository.js';
import { readBalances } from './settlements.js';
import { normalizedId } from './split.js';
import type { PolicyContext } from './policies.js';

export function parsePaymentReminder(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== 1 || !('recipientId' in value)) {
    throw new ExpenseError(400, 'INVALID_PAYMENT_REMINDER');
  }
  return normalizedId(value.recipientId);
}

type ReminderRow = {
  id: string;
  recipient_id: string;
  created_at: Date;
  next_allowed_at: Date;
};

function view(row: ReminderRow) {
  return {
    id: row.id,
    recipientId: row.recipient_id,
    createdAt: row.created_at.toISOString(),
    nextAllowedAt: row.next_allowed_at.toISOString(),
  };
}

/** Serialize with ledger writes and record a reminder and its event together. */
export async function requestPaymentReminder(pool: pg.Pool, args: {
  groupId: string;
  senderId: string;
  recipientId: string;
  key: string;
  currency: string;
  context: PolicyContext;
  requestId: string;
}) {
  const { groupId, senderId, recipientId, key, currency, context, requestId } = args;
  if (senderId === recipientId) throw new ExpenseError(400, 'SELF_PAYMENT_REMINDER');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await assertEnabled(client, context);
    await lockLedger(client, groupId, currency);

    const { rows: [existing] } = await client.query<ReminderRow>(
      'SELECT * FROM expense_payment_reminders WHERE group_id=$1 AND sender_id=$2 AND idempotency_key=$3',
      [groupId, senderId, key],
    );
    if (existing) {
      if (existing.recipient_id !== recipientId) throw new ExpenseError(409, 'IDEMPOTENCY_CONFLICT');
      await client.query('COMMIT');
      return { reminder: view(existing), replay: true };
    }

    const balances = await readBalances(client, groupId, currency, context);
    if (!balances.suggestedPayments.some(payment =>
      payment.fromUserId === recipientId && payment.toUserId === senderId
    )) throw new ExpenseError(409, 'PAYMENT_REMINDER_NOT_OWED');

    // Read the clock after acquiring the ledger lock, including after a long wait.
    const { rows: [clock] } = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
    const cooldown = await client.query(
      'SELECT 1 FROM expense_payment_reminders WHERE group_id=$1 AND sender_id=$2 AND recipient_id=$3 AND next_allowed_at>$4',
      [groupId, senderId, recipientId, clock.now],
    );
    if (cooldown.rowCount) throw new ExpenseError(429, 'PAYMENT_REMINDER_COOLDOWN');

    const id = randomUUID();
    const { rows: [row] } = await client.query<ReminderRow>(
      'INSERT INTO expense_payment_reminders ' +
      '(id,group_id,sender_id,recipient_id,idempotency_key,created_at,next_allowed_at) ' +
      "VALUES ($1,$2,$3,$4,$5,$6,$6::timestamptz+interval '24 hours') RETURNING *",
      [id, groupId, senderId, recipientId, key, clock.now],
    );
    const eventId = randomUUID();
    const event = {
      id: eventId, type: 'expense.reminder_requested', version: 1, source: 'expenses',
      occurredAt: row.created_at.toISOString(), subject: id, requestId,
      data: { groupId, reminderId: id, senderId, recipientId },
    };
    await client.query('INSERT INTO expense_event_outbox(id,payload) VALUES ($1,$2)', [eventId, event]);
    await client.query('COMMIT');
    return { reminder: view(row), replay: false };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
