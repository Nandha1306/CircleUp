import type { Pool } from 'pg';
import type { RevocationEvent } from '../../../../packages/events/contract.js';
import { revocationGroup } from '../../../../packages/events/stream.js';

/** Persist receipts and effects together in the consumer-owned database. */
export class RevocationRepository {
  /** Receive only Realtime's pool; never read the producer's private database. */
  constructor(private readonly pool: Pool) {}

  /** Fail worker initialization if its own migration is missing. */
  async ready(): Promise<void> {
    await this.pool.query('SELECT event_id FROM realtime.processed_events LIMIT 0');
    await this.pool.query('SELECT session_id FROM realtime.revoked_sessions LIMIT 0');
    await this.pool.query('SELECT entry_id FROM realtime.delivery_failures LIMIT 0');
  }

  /** Unique receipt insertion serializes duplicate event application, including across processes. */
  async apply(
    event: RevocationEvent,
    beforeCommit?: () => Promise<void>
  ): Promise<boolean> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');

      const receipt = await client.query(
        'INSERT INTO realtime.processed_events(consumer_name,event_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING event_id',
        [revocationGroup, event.id],
      );

      if (receipt.rowCount) {
        await client.query(
          `INSERT INTO realtime.revoked_sessions(session_id,user_id,revoked_at,source_event_id)
           VALUES($1,$2,$3,$4) ON CONFLICT(session_id) DO NOTHING`,
          [event.data.sessionId, event.data.userId, event.occurredAt, event.id],
        );

        await beforeCommit?.();
      }

      await client.query('COMMIT');

      return receipt.rowCount === 1;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /** Count processing failures durably; a restart must not reset the retry budget. */
  async failed(entryId: string): Promise<number> {
    return (
      await this.pool.query<{ attempts: number }>(
        `INSERT INTO realtime.delivery_failures(consumer_name,entry_id,attempts,last_error)
       VALUES($1,$2,1,'PROCESSING_FAILED') ON CONFLICT(consumer_name,entry_id)
       DO UPDATE SET attempts=realtime.delivery_failures.attempts+1 RETURNING attempts`,
        [revocationGroup, entryId],
      )
    ).rows[0].attempts;
  }
}
