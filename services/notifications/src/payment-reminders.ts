import { randomUUID } from 'node:crypto';
import { EventStream } from '../../../packages/events/stream.js';
import { paymentReminderEvent, validateEventEnvelope } from '../../../packages/events/contract.js';
import { getPool } from './db.js';

type Membership = (groupId: string, senderId: string, recipientId: string) => Promise<boolean>;

/** Store a receipt even when membership was removed before delivery. */
export async function receivePaymentReminder(value: unknown, canDeliver: Membership): Promise<void> {
  const event = paymentReminderEvent(value);
  const { groupId, reminderId, senderId, recipientId } = event.data;
  const db = getPool();
  // A lost ACK can be retried without another RPC, even if Groups is unavailable.
  const seen = await db.query(
    'SELECT 1 FROM payment_reminder_receipts WHERE envelope_id=$1 OR reminder_id=$2',
    [event.id, reminderId],
  );
  if (seen.rowCount) return;
  const eligible = await canDeliver(groupId, senderId, recipientId);
  // One statement makes receipt and inbox insert atomic under concurrent delivery.
  await db.query(
    'WITH receipt AS (' +
    ' INSERT INTO payment_reminder_receipts(envelope_id,reminder_id,group_id)' +
    ' VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING group_id' +
    ') INSERT INTO notifications(event_id,user_id,kind,title,group_id)' +
    " SELECT $1,$4,'payment_reminder','Payment reminder',group_id FROM receipt" +
    ' WHERE $5::boolean AND NOT EXISTS (' +
    ' SELECT 1 FROM notification_preferences WHERE user_id=$4 AND $3=ANY(muted_group_ids))',
    [event.id, reminderId, groupId, recipientId, eligible],
  );
}

/** Dedicated consumer group leaves the Realtime cursor untouched. */
export class PaymentReminderConsumer {
  private readonly name = randomUUID();
  private readonly stream: EventStream;
  private cursor = '0-0';

  constructor(url: string, private readonly canDeliver: Membership) {
    this.stream = new EventStream(url, 'expenses.events', 'notifications-payment-reminders-v1');
  }

  async tick(): Promise<number> {
    await this.stream.ready();
    await this.stream.group();
    const stale = await this.stream.recover(this.name, this.cursor, 60000);
    this.cursor = stale.cursor;
    let count = 0;
    let failed = false;
    for (const entry of [...stale.entries, ...await this.stream.read(this.name)]) {
      try {
        const value: unknown = JSON.parse(entry.body);
        validateEventEnvelope(value);
        const envelope = value as { type?: string; source?: string };
        if (envelope?.source !== 'expenses') throw Error('Invalid event');
        if (envelope.type === 'expense.reminder_requested') {
          await receivePaymentReminder(value, this.canDeliver);
          count++;
        }
        await this.stream.ack(entry.id);
      } catch {
        failed = true;
      }
    }
    if (failed) throw Error('Payment reminder pending retry');
    return count;
  }

  close() { this.stream.close(); }
}
