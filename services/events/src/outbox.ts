import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

/** Publish Events-owned durable announce rows; callbacks receive the exact serialized JSON body. */
export class EventAnnouncementOutbox {
  constructor(private readonly pool: Pool) {}

  async ready(): Promise<void> {
    await this.pool.query('SELECT id FROM event_announce_outbox LIMIT 0');
  }

  /** Claim a small batch, release database locks before network I/O, and retry failed publishes. */
  async tick(publish: (body: string) => Promise<unknown>): Promise<number> {
    const token = randomUUID();
    const rows = (await this.pool.query<{ id: string; payload: unknown }>(
      `WITH due AS (
         SELECT id FROM event_announce_outbox
         WHERE published_at IS NULL AND next_attempt_at <= now()
           AND (lease_until IS NULL OR lease_until <= now())
         ORDER BY created_at,id LIMIT 10 FOR UPDATE SKIP LOCKED
       )
       UPDATE event_announce_outbox o
       SET lease_token=$1,lease_until=now()+interval '60 seconds',attempts=attempts+1
       FROM due WHERE o.id=due.id RETURNING o.id,o.payload`, [token],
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
