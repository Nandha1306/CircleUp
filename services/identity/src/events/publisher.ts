import {
  becameAdultEvent,
  identityPolicyEvent,
  revocationEvent,
} from '../../../../packages/events/contract.js';
import type { Pool } from 'pg';
import type { EventStream } from '../../../../packages/events/stream.js';
import { OutboxRepository, type OutboxClaim } from './repository.js';

/** Execute one bounded pass; startup/retry scheduling belongs to the worker process. */
export class OutboxPublisher {
  /** Receive storage and transport so failures can be tested without changing business code. */
  constructor(
    private readonly repository: OutboxRepository,
    private readonly stream: Pick<EventStream, 'publish'>,
  ) {}

  /** A fault hook lets acceptance tests terminate after XADD but before publication bookkeeping. */
  async tick(afterPublish?: (claim: OutboxClaim) => Promise<void>): Promise<number> {
    const claims = await this.repository.claim();

    for (const claim of claims) {
      try {
        const event = claim.payload.type === 'member.became_adult'
          ? becameAdultEvent(claim.payload)
          : revocationEvent(claim.payload);

        await this.stream.publish(JSON.stringify(event));
        await afterPublish?.(claim);
        await this.repository.published(claim);
      } catch {
        // Unknown publish outcomes are retried with the original UUID, never declared successful.
        await this.repository.retry(claim);
      }
    }

    return claims.length;
  }
}

// Lock one pending policy event until publication is recorded. A crash can redeliver it.
export async function publishPolicy(
  pool: Pool,
  stream: Pick<EventStream, 'publish'>,
): Promise<void> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const row = (
      await client.query(`SELECT id,payload FROM identity.policy_outbox
      WHERE published_at IS NULL ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`)
    ).rows[0];

    if (row) {
      await stream.publish(JSON.stringify(identityPolicyEvent(row.payload)));

      await client.query('UPDATE identity.policy_outbox SET published_at=now() WHERE id=$1', [
        row.id,
      ]);
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
