import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import {
  becameAdultEvent,
  revocationEvent,
  type BecameAdultEvent,
  type RevocationEvent,
} from '../../../../packages/events/contract.js';

/** One event leased to this publisher. */
export interface OutboxClaim {
  id: string;
  payload: RevocationEvent | BecameAdultEvent;
  leaseToken: string;
  attempts: number;
}

/** Queue an immutable event on the caller's connection, never on a second transaction. */
export async function enqueueRevocation(client: PoolClient, event: RevocationEvent): Promise<void> {
  revocationEvent(event);

  await client.query('INSERT INTO identity.event_outbox(id,session_id,payload) VALUES($1,$2,$3)', [
    event.id,
    event.data.sessionId,
    event,
  ]);
}

/** Queue a "now 18" event on the caller's connection; it belongs to no login, so session_id stays empty. */
export async function enqueueBecameAdult(
  client: PoolClient,
  event: BecameAdultEvent,
): Promise<void> {
  becameAdultEvent(event);

  await client.query('INSERT INTO identity.event_outbox(id,payload) VALUES($1,$2)', [
    event.id,
    event,
  ]);
}

/** Use database-clock leases to coordinate independent publisher processes. */
export class OutboxRepository {
  /** Share Identity storage; every claim is one atomic SQL statement. */
  constructor(private readonly pool: Pool) {}

  /** Confirm the migration exists without fetching event bodies. */
  async ready(): Promise<void> {
    await this.pool.query('SELECT id FROM identity.event_outbox LIMIT 0');
  }

  /**
   * Claim one bounded batch atomically; no database lock remains during network publication.
   * Sign-outs (rows with a session) go first, so many birthday events cannot delay them.
   */
  async claim(limit = 10, leaseMs = 60_000): Promise<OutboxClaim[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || leaseMs < 1000) {
      throw new Error('Invalid outbox claim configuration');
    }

    const token = randomUUID();

    return (
      await this.pool.query<OutboxClaim>(
        `WITH due AS (
        SELECT id FROM identity.event_outbox
        WHERE published_at IS NULL AND next_attempt_at <= clock_timestamp()
          AND (lease_until IS NULL OR lease_until <= clock_timestamp())
        ORDER BY (session_id IS NULL),created_at,id LIMIT $1 FOR UPDATE SKIP LOCKED
      )
      UPDATE identity.event_outbox o SET lease_token=$2,
        lease_until=clock_timestamp()+($3 * interval '1 millisecond'),attempts=attempts+1
      FROM due WHERE o.id=due.id
      RETURNING o.id,o.payload,o.lease_token AS "leaseToken",o.attempts`,
        [limit, token, leaseMs],
      )
    ).rows;
  }

  /** Fence completion by token so a stale worker cannot acknowledge a newer worker's lease. */
  async published(claim: OutboxClaim): Promise<void> {
    await this.pool.query(
      `UPDATE identity.event_outbox SET published_at=clock_timestamp(),lease_token=NULL,
         lease_until=NULL,last_error=NULL WHERE id=$1 AND lease_token=$2`,
      [claim.id, claim.leaseToken],
    );
  }

  /** Preserve the original envelope and retry with capped exponential backoff after ambiguous outcomes. */
  async retry(claim: OutboxClaim): Promise<void> {
    const delayMs = Math.min(60_000, 250 * 2 ** Math.min(claim.attempts, 8));

    await this.pool.query(
      `UPDATE identity.event_outbox SET lease_token=NULL,lease_until=NULL,
         next_attempt_at=clock_timestamp()+($3 * interval '1 millisecond'),
         last_error='PUBLISH_UNAVAILABLE' WHERE id=$1 AND lease_token=$2`,
      [claim.id, claim.leaseToken, delayMs],
    );
  }
}
