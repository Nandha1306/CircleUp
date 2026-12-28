import {
  becameAdultEvent,
  identityPolicyEvent,
  revocationEvent
} from '../../../../packages/events/contract.js';
import { EventStream, type StreamEntry } from '../../../../packages/events/stream.js';
import { RevocationRepository } from './repository.js';

/** Keep business commit before ACK; every re-delivery passes the durable receipt gate. */
export class RevocationConsumer {
  private cursor = '0-0';

  /** Keep logical receipts fixed while this name identifies one worker's stream ownership. */
  constructor(
    private readonly repository: RevocationRepository,
    private readonly stream: EventStream,
    private readonly name: string,
    private readonly idleMs = 30_000,
    private readonly maxAttempts = 5,
  ) {
    if (!name || idleMs < 0 || maxAttempts < 1) {
      throw new Error('Invalid consumer configuration');
    }
  }

  /** Reclaimed and new entries use the same idempotent processing path. */
  async process(
    entry: StreamEntry,
    afterCommit?: (entry: StreamEntry) => Promise<void>
  ): Promise<void> {
    try {
      if (Buffer.byteLength(entry.body) > 16_384) throw new Error('INVALID_EVENT');
      const body = JSON.parse(entry.body);

      // This consumer owns revocations only. Validate other Identity events before acknowledging them.
      if (body.type === 'policy.changed' && body.source === 'identity') {
        identityPolicyEvent(body);
        await this.stream.ack(entry.id);
        return;
      }

      if (body.type === 'member.became_adult') {
        becameAdultEvent(body);
        await this.stream.ack(entry.id);
        return;
      }

      const event = revocationEvent(body);

      await this.repository.apply(event);
    } catch {
      if (await this.repository.failed(entry.id) < this.maxAttempts) return;
      // A failed DLQ append throws and deliberately leaves the original pending.
      await this.stream.deadLetter(entry);
      await this.stream.ack(entry.id);

      return;
    }

    // A lost ACK or crash here must not cause another application after restart.
    await afterCommit?.(entry);
    await this.stream.ack(entry.id);
  }

  /** Bounded polling plus recovery cursor ensures neither new work nor old pending entries starve. */
  async tick(afterCommit?: (entry: StreamEntry) => Promise<void>): Promise<number> {
    const recovery = await this.stream.recover(this.name, this.cursor, this.idleMs);

    this.cursor = recovery.cursor;
    const entries = [...recovery.entries, ...await this.stream.read(this.name)];

    for (const entry of entries) await this.process(entry, afterCommit);

    return entries.length;
  }
}
