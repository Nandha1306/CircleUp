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
  return occurred > now + 5000 || !Number.isFinite(deadline) || deadline <= now ? undefined : deadline;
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
  const { groupId, callId, callerId, calleeId } = event.data;
  if (event.type === 'call.ended') {
    await db.query(`INSERT INTO call_push_events(call_id,event_id,group_id,expires_at,ended)
      VALUES($1,$2,$3,now(),true) ON CONFLICT(call_id) DO UPDATE SET ended=true`, [callId, event.id, groupId]);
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

/** Recheck membership, blocking and preferences immediately before a bounded send. */
export async function sendCallPushes(
  sender: Pick<PhonePush, 'notifyCall'>,
  members: CallMembers,
): Promise<number> {
  const db = await getPool().connect();
  try {
    await db.query('BEGIN');
    const found = await db.query<{
      call_id: string;
      device_id: string;
      user_id: string;
      group_id: string;
      caller_id: string;
      callee_id: string | null;
      expires_at: Date;
      ended: boolean;
    }>(`SELECT d.*,e.group_id,e.caller_id,e.callee_id,e.expires_at,e.ended
      FROM call_push_deliveries d JOIN call_push_events e USING(call_id)
      WHERE d.state='pending' ORDER BY e.expires_at,d.device_id LIMIT 1 FOR UPDATE OF d SKIP LOCKED`);
    const job = found.rows[0];
    if (!job) {
      await db.query('COMMIT');
      return 0;
    }
    let sent = false;
    if (!job.ended && job.expires_at.getTime() > Date.now()) {
      const current = await members(job.group_id, job.caller_id);
      const device = await db.query<{ token: string }>(`SELECT d.token FROM notification_devices d
        LEFT JOIN notification_preferences p ON p.user_id=d.user_id
        WHERE d.device_id=$1 AND d.user_id=$2 AND d.platform='android'
          AND COALESCE(p.push_enabled,true) AND NOT COALESCE($3::uuid=ANY(p.muted_group_ids),false)`,
      [job.device_id, job.user_id, job.group_id]);
      if (
        current.includes(job.caller_id) &&
        current.includes(job.user_id) &&
        job.user_id !== job.caller_id &&
        (!job.callee_id || job.callee_id === job.user_id) &&
        device.rows[0]
      ) {
        const token = device.rows[0].token;
        const outcome = await sender.notifyCall(token, job.expires_at.getTime());
        if (outcome === 'retry') throw Error('Provider unavailable');
        sent = outcome === 'sent';
        if (outcome === 'gone') await db.query(
          'DELETE FROM notification_devices WHERE device_id=$1 AND user_id=$2 AND token=$3',
          [job.device_id, job.user_id, token],
        );
      }
    }
    await db.query('UPDATE call_push_deliveries SET state=$3 WHERE call_id=$1 AND device_id=$2',
      [job.call_id, job.device_id, sent ? 'sent' : 'skipped']);
    await db.query('COMMIT');
    return sent ? 1 : 0;
  } catch {
    await db.query('ROLLBACK');
    throw Error('Call push pending retry');
  } finally {
    db.release();
  }
}

/** Independent Calls stream cursor; service failures retain entries for reclaim. */
export class CallPushConsumer {
  private readonly name = randomUUID();
  private readonly stream: EventStream;
  private cursor = '0-0';

  constructor(url: string, private readonly members: CallMembers) {
    this.stream = new EventStream(url, 'calls.events', 'notifications-call-push-v1');
  }
  async tick(): Promise<number> {
    await this.stream.ready();
    await this.stream.group();
    const stale = await this.stream.recover(this.name, this.cursor, 1000);
    this.cursor = stale.cursor;
    let failed = false;
    let queued = 0;
    for (const entry of [...stale.entries, ...await this.stream.read(this.name)]) {
      try {
        const value: unknown = JSON.parse(entry.body);
        if (!validate(value) || (value as CallEvent).source !== 'calls') throw Error('Invalid event');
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
