import { revocationEvent } from '../../../../packages/events/contract.js';
import type { EventStream } from '../../../../packages/events/stream.js';
import { OutboxRepository, type OutboxClaim } from './repository.js';

/** Execute one bounded pass; startup/retry scheduling belongs to the worker process. */
export class OutboxPublisher {
  /** Receive storage and transport so failures can be tested without changing business code. */
  constructor(private readonly repository: OutboxRepository, private readonly stream: Pick<EventStream, 'publish'>) {}

  /** A fault hook lets acceptance tests terminate after XADD but before publication bookkeeping. */
  async tick(afterPublish?: (claim: OutboxClaim) => Promise<void>): Promise<number> {
    const claims = await this.repository.claim();
    for (const claim of claims) {
      try {
        await this.stream.publish(JSON.stringify(revocationEvent(claim.payload)));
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
