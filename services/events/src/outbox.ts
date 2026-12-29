import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

/** Publish durable announcements, change notices and reminders with the original serialized envelope. */
export class EventAnnouncementOutbox {
  constructor(private readonly pool: Pool) {}

  async ready(): Promise<void> {
    await this.pool.query('SELECT id FROM event_announce_outbox LIMIT 0');
    await this.pool.query('SELECT event_id FROM event_reminder_schedule LIMIT 0');
  }

  // Keep PostgreSQL precision so a restart just after start cannot replay the zero offset.
  private startedAt?: string;

  /** Claim whole events so two schedulers cannot split a backlog of offsets. */
  async scheduleReminders(now?: Date): Promise<number> {
    const result = await this.pool.query<{ checked_at: string; queued: number }>(
      `WITH clock AS (
         SELECT COALESCE($1::timestamptz,statement_timestamp()) AS checked_at
       ), claimed AS (
         SELECT e.id,e.starts_at,c.checked_at
         FROM (
           SELECT event_id,min(due_at) AS first_due FROM event_reminder_schedule
           WHERE transferred_at IS NULL AND due_at<=(SELECT checked_at FROM clock)
           GROUP BY event_id
         ) pending JOIN events e ON e.id=pending.event_id CROSS JOIN clock c
         ORDER BY pending.first_due,e.id
         LIMIT 100 FOR NO KEY UPDATE OF e SKIP LOCKED
       ), processed AS (
         UPDATE event_reminder_schedule s SET transferred_at=statement_timestamp()
         FROM claimed e
         WHERE s.event_id=e.id AND s.transferred_at IS NULL AND s.due_at<=e.checked_at
         RETURNING s.event_id,s.group_id,s.occurrence_id,s.due_at,s.reminder_minutes,
                   e.starts_at,e.checked_at
       ), latest AS (
         SELECT DISTINCT ON (event_id) *,gen_random_uuid() AS envelope_id
         FROM processed
         WHERE starts_at>checked_at
            OR (reminder_minutes=0 AND due_at>=COALESCE($2::timestamptz,checked_at))
         ORDER BY event_id,due_at DESC
       ), queued AS (
         INSERT INTO event_announce_outbox(id,payload,created_at)
         SELECT envelope_id,jsonb_build_object(
           'id',envelope_id,'type','event.reminder_due','version',1,'source','events',
           'occurredAt',to_char(due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
           'subject',group_id,'requestId',gen_random_uuid(),
           'data',jsonb_build_object('groupId',group_id,'eventId',event_id,'occurrenceId',occurrence_id)
         ),statement_timestamp() FROM latest
         RETURNING id
       )
       SELECT checked_at::text,(SELECT count(*)::int FROM queued) AS queued FROM clock`,
      [now?.toISOString() ?? null, this.startedAt ?? null],
    );
    this.startedAt ??= result.rows[0].checked_at;
    return result.rows[0].queued;
  }

  /**
   * Recheck work already in the outbox or Valkey: the worker may have restarted, or the event
   * may have been moved or cancelled. After a move, due_at no longer matches the event's start.
   */
  async canDeliverReminder(
    data: { eventId: string; groupId: string; occurrenceId: string },
    now?: Date,
  ): Promise<boolean> {
    if (!this.startedAt) throw Error('Reminder scheduler has not started');
    const result = await this.pool.query(
      `SELECT 1 FROM event_reminder_schedule s JOIN events e ON e.id=s.event_id
       WHERE s.event_id=$1 AND s.group_id=$2 AND s.occurrence_id=$3
         AND s.transferred_at IS NOT NULL
         AND e.cancelled_at IS NULL
         AND s.reminder_minutes = ANY(e.reminder_minutes)
         AND s.due_at = e.starts_at - s.reminder_minutes * interval '1 minute'
         AND CASE WHEN s.reminder_minutes=0 THEN s.due_at >= $4::timestamptz
                  ELSE e.starts_at > COALESCE($5::timestamptz,statement_timestamp())
                    AND NOT EXISTS (
                      SELECT 1 FROM event_reminder_schedule newer
                      WHERE newer.event_id=s.event_id AND newer.due_at>s.due_at
                        AND newer.due_at = e.starts_at - newer.reminder_minutes * interval '1 minute'
                        AND newer.due_at <= COALESCE($5::timestamptz,statement_timestamp())
                    )
             END`,
      [data.eventId, data.groupId, data.occurrenceId, this.startedAt, now?.toISOString() ?? null],
    );
    return result.rowCount === 1;
  }

  /** Claim a small batch, release database locks before network I/O, and retry failed publishes. */
  async tick(
    publish: (body: string) => Promise<unknown>,
    scope: 'all' | 'announcements' = 'all',
  ): Promise<number> {
    const token = randomUUID();
    const rows = (await this.pool.query<{ id: string; payload: unknown }>(
      `WITH due AS (
         SELECT id FROM event_announce_outbox
         WHERE published_at IS NULL AND next_attempt_at <= now()
           AND (lease_until IS NULL OR lease_until <= now())
           AND ($2::boolean OR payload->>'type' = 'event.announce_requested')
         ORDER BY created_at,id LIMIT 10 FOR UPDATE SKIP LOCKED
       )
       UPDATE event_announce_outbox o
       SET lease_token=$1,lease_until=now()+interval '60 seconds',attempts=attempts+1
       FROM due WHERE o.id=due.id RETURNING o.id,o.payload`, [token, scope === 'all'],
    )).rows;

    for (const row of rows) {
      try {
        await publish(JSON.stringify(row.payload));
        await this.pool.query(
          `UPDATE event_announce_outbox SET published_at=now(),lease_token=NULL,lease_until=NULL
           WHERE id=$1 AND lease_token=$2`, [row.id, token],
        );
      } catch {
        await this.pool.query(
          `UPDATE event_announce_outbox SET lease_token=NULL,lease_until=NULL,
           next_attempt_at=now()+interval '5 seconds' WHERE id=$1 AND lease_token=$2`, [row.id, token],
        );
      }
    }
    return rows.length;
  }
}
