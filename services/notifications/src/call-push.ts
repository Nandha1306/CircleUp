import { randomUUID } from 'node:crypto';
import { EventStream } from '../../../packages/events/stream.js';
import { validate } from './stream.js';
import { getPool } from './db.js';
import type { PhonePush } from './phone-push.js';

const RING_MS = 60_000;
export type CallMembers = (groupId: string, callerId: string) => Promise<string[]>;
type CallEvent = {
  id: string;
  source: string;
  type: string;
  occurredAt: string;
  subject: string;
  data: {
    groupId: string;
    callId: string;
    callerId?: string;
    calleeId?: string;
    ringsUntil?: string;
    answeredIds?: string[];
  };
};

/** Ignore legacy caller-less events; a timestamp bounds even delayed or replayed messages. */
export function callPushDeadline(value: unknown, now = Date.now()): number | undefined {
  if (!validate(value)) throw Error('Invalid call event');
  const event = value as CallEvent;
  if (event.source !== 'calls' || event.subject !== event.data.callId) throw Error('Invalid call context');
  if (event.type !== 'call.ringing' || !event.data.callerId) return undefined;
  const occurred = Date.parse(event.occurredAt);
  const deadline = Math.min(occurred + RING_MS, event.data.ringsUntil ? Date.parse(event.data.ringsUntil) : occurred + RING_MS);
  return occurred > now + 5000 || !Number.isFinite(deadline) || deadline - now < 5000 ? undefined : deadline;
}

/** Commit call/device receipts before ACK; replay cannot enqueue another logical ring. */
export async function receiveCallPush(
  value: unknown,
  members: CallMembers,
): Promise<number> {
  if (!validate(value)) throw Error('Invalid call event');
  const event = value as CallEvent;
  if (event.source !== 'calls' || event.subject !== event.data.callId) throw Error('Invalid call context');
  const db = getPool();
  const { groupId, callId, callerId, calleeId, answeredIds } = event.data;
  if (event.type === 'call.ended') {
    // One statement, so nobody who answered can be told in between that they missed the call.
    // An event without the list cannot say who missed it, so then nobody is told.
    await db.query(`WITH ended AS (
        INSERT INTO call_push_events(call_id,event_id,group_id,expires_at,ended)
        VALUES($1,$2,$3,now(),true) ON CONFLICT(call_id) DO UPDATE SET ended=true
      )
      UPDATE call_push_deliveries SET state='skipped'
      WHERE call_id=$1 AND ($4::uuid[] IS NULL OR user_id=ANY($4))`,
    [callId, event.id, groupId, answeredIds ?? null]);
    return 0;
  }
  const deadline = callPushDeadline(value);
  if (!deadline || !callerId) return 0;
  const current = [...new Set(await members(groupId, callerId))];
  if (!current.includes(callerId)) return 0;
  const recipients = current.filter(id => id !== callerId && (!calleeId || id === calleeId));
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const saved = await client.query(`INSERT INTO call_push_events(call_id,event_id,group_id,caller_id,callee_id,expires_at)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING call_id`,
    [callId, event.id, groupId, callerId, calleeId ?? null, new Date(deadline)]);
    if (!saved.rowCount) {
      await client.query('COMMIT');
      return 0;
    }
    const queued = await client.query(`INSERT INTO call_push_deliveries(call_id,device_id,user_id)
      SELECT $1,d.device_id,d.user_id FROM notification_devices d
      LEFT JOIN notification_preferences p ON p.user_id=d.user_id
      WHERE d.platform='android' AND d.user_id=ANY($2::uuid[])
        AND COALESCE(p.push_enabled,true) AND NOT COALESCE($3::uuid=ANY(p.muted_group_ids),false)
      ON CONFLICT DO NOTHING`, [callId, recipients, groupId]);
    await client.query('COMMIT');
    return queued.rowCount ?? 0;
  } catch {
    await client.query('ROLLBACK');
    throw Error('Call push enqueue unavailable');
  } finally {
    client.release();
  }
}

/** Commit bounded claims before sending: a crash may miss a ring, but cannot repeat it. */
export async function sendCallPushes(
  sender: Pick<PhonePush, 'notifyCall'>,
  members: CallMembers,
): Promise<number> {
  const pool = getPool();
  const db = await pool.connect();
  let jobs: { call_id: string; device_id: string }[];
  try {
    await db.query('BEGIN');
    const claimed = await db.query<{ call_id: string; device_id: string }>(`
      WITH due AS (
        SELECT d.call_id,d.device_id FROM call_push_deliveries d
        JOIN call_push_events e USING(call_id)
        WHERE d.state='pending' ORDER BY e.expires_at,d.device_id
        LIMIT 20 FOR UPDATE OF d SKIP LOCKED
      )
      UPDATE call_push_deliveries d SET state='sending' FROM due
      WHERE d.call_id=due.call_id AND d.device_id=due.device_id
      RETURNING d.call_id,d.device_id`);
    jobs = claimed.rows;
    await db.query('COMMIT');
  } catch {
    await db.query('ROLLBACK');
    throw Error('Call push pending retry');
  } finally {
    db.release();
  }

  // No database transaction is held across a Groups RPC or provider request.
  const outcomes = await Promise.allSettled(jobs.map(async job => {
    const key = [job.call_id, job.device_id];
    let retryable = true;
    try {
      const found = await pool.query<{
        token: string; user_id: string; group_id: string; caller_id: string;
        callee_id: string | null; expires_at: Date;
      }>(`SELECT n.token,d.user_id,e.group_id,e.caller_id,e.callee_id,e.expires_at
        FROM call_push_deliveries d JOIN call_push_events e USING(call_id)
        JOIN notification_devices n ON n.device_id=d.device_id AND n.user_id=d.user_id
        LEFT JOIN notification_preferences p ON p.user_id=d.user_id
        WHERE d.call_id=$1 AND d.device_id=$2 AND d.state='sending'
          AND NOT e.ended AND e.expires_at>=now()+interval '5 seconds'
          AND n.platform='android' AND COALESCE(p.push_enabled,true)
          AND NOT COALESCE(e.group_id=ANY(p.muted_group_ids),false)`, key);
      const device = found.rows[0];
      let outcome: Awaited<ReturnType<typeof sender.notifyCall>> = 'expired';
      if (device) {
        const current = await members(device.group_id, device.caller_id);
        if (current.includes(device.caller_id) && current.includes(device.user_id) &&
          device.user_id !== device.caller_id && (!device.callee_id || device.callee_id === device.user_id)) {
          outcome = await sender.notifyCall(device.token, device.expires_at.getTime());
          if (outcome === 'retry') throw Error('Provider unavailable');
          retryable = false;
          if (outcome === 'gone') await pool.query(
            'DELETE FROM notification_devices WHERE device_id=$1 AND user_id=$2 AND token=$3',
            [job.device_id, device.user_id, device.token],
          );
        }
      }
      retryable = false;
      await pool.query(`UPDATE call_push_deliveries SET state=$3
        WHERE call_id=$1 AND device_id=$2 AND state='sending'`,
      [...key, outcome === 'sent' ? 'sent' : 'skipped']);
      return outcome;
    } catch {
      // Only a confirmed failed send is retryable. A process crash leaves its claim intact.
      if (retryable) await pool.query(`UPDATE call_push_deliveries SET state='pending'
        WHERE call_id=$1 AND device_id=$2 AND state='sending'`, key);
      throw Error('Call push pending retry');
    }
  }));
  const rejected = outcomes.filter(result => result.status === 'fulfilled' && result.value === 'rejected').length;
  if (rejected) console.warn('Rejected call push devices:', rejected);
  if (outcomes.some(result => result.status === 'rejected')) throw Error('Call push pending retry');
  return outcomes.filter(result => result.status === 'fulfilled' && result.value === 'sent').length;
}

/**
 * Replace the ringing notice of people who did not answer with "Missed call".
 * It also silences a phone that is still ringing after the caller hung up.
 */
export async function sendMissedCalls(sender: Pick<PhonePush, 'notifyMissedCall'>): Promise<number> {
  const pool = getPool();

  // Claimed before sending: a crash may lose this notice, but cannot repeat it.
  // Both notices share one place on the phone, so a newer call that still rings goes first.
  const claimed = await pool.query<{ call_id: string; device_id: string; token: string }>(`
    WITH due AS (
      SELECT d.call_id,d.device_id,n.token FROM call_push_deliveries d
      JOIN call_push_events e USING(call_id)
      JOIN notification_devices n ON n.device_id=d.device_id AND n.user_id=d.user_id
      LEFT JOIN notification_preferences p ON p.user_id=d.user_id
      WHERE d.state='sent' AND e.ended AND e.caller_id IS NOT NULL
        AND COALESCE(p.push_enabled,true) AND NOT COALESCE(e.group_id=ANY(p.muted_group_ids),false)
        AND NOT EXISTS (
          SELECT 1 FROM call_push_deliveries newer JOIN call_push_events ringing USING(call_id)
          WHERE newer.device_id=d.device_id AND NOT ringing.ended AND ringing.expires_at>now()
        )
      LIMIT 20 FOR UPDATE OF d SKIP LOCKED
    )
    UPDATE call_push_deliveries d SET state='skipped' FROM due
    WHERE d.call_id=due.call_id AND d.device_id=due.device_id
    RETURNING d.call_id,d.device_id,due.token`);

  const outcomes = await Promise.all(claimed.rows.map(async job => {
    const outcome = await sender.notifyMissedCall(job.token).catch(() => 'retry' as const);
    if (outcome === 'retry') await pool.query(
      `UPDATE call_push_deliveries SET state='sent' WHERE call_id=$1 AND device_id=$2 AND state='skipped'`,
      [job.call_id, job.device_id],
    );
    return outcome;
  }));

  if (outcomes.includes('retry')) throw Error('Missed call push pending retry');
  return outcomes.filter(outcome => outcome === 'sent').length;
}

/** Retain only a one-day replay window, cascading its per-device receipts. */
export async function pruneCallPushes(): Promise<void> {
  await getPool().query("DELETE FROM call_push_events WHERE created_at<now()-interval '1 day'");
}

/** Independent Calls stream cursor; service failures retain entries for reclaim. */
export class CallPushConsumer {
  private readonly name = randomUUID();
  private readonly stream: EventStream;
  private cursor = '0-0';
  private pruneAfter = 0;

  constructor(url: string, private readonly members: CallMembers) {
    this.stream = new EventStream(url, 'calls.events', 'notifications-call-push-v1');
  }
  async tick(): Promise<number> {
    await this.stream.ready();
    await this.stream.group();
    if (Date.now() >= this.pruneAfter) {
      await pruneCallPushes();
      this.pruneAfter = Date.now() + 60_000;
    }
    const stale = await this.stream.recover(this.name, this.cursor, 5000);
    this.cursor = stale.cursor;
    let failed = false;
    let queued = 0;
    for (const entry of [...stale.entries, ...await this.stream.read(this.name)]) {
      try {
        let value: unknown;
        try { value = JSON.parse(entry.body); } catch { /* Invalid JSON is dead-lettered below. */ }
        if (!validate(value) || (value as CallEvent).source !== 'calls' ||
          (value as CallEvent).subject !== (value as CallEvent).data.callId) {
          await this.stream.deadLetter(entry);
          await this.stream.ack(entry.id);
          continue;
        }
        if (['call.ringing', 'call.ended'].includes((value as CallEvent).type)) {
          queued += await receiveCallPush(value, this.members);
        }
        await this.stream.ack(entry.id);
      } catch {
        failed = true;
      }
    }
    if (failed) throw Error('Call push stream pending retry');
    return queued;
  }
  close() {
    this.stream.close();
  }
}
