import type { Pool } from 'pg';
import { EventStream } from '../../../packages/events/stream.js';
import { workerName } from '../../../packages/events/worker.js';
import { groupInvalidation, snapshotTypes } from '../../../packages/events/group.js';
import { domainPolicyEvent, validateEventEnvelope, type DomainPolicyEvent } from '../../../packages/events/contract.js';
import type { ValkeyReplay } from './replay.js';

export const groupFeedName = 'realtime-group-feed-v1';

/** Consume producer-owned streams into disposable, idempotent snapshot invalidations. */
export class GroupFeed {
  private readonly name = workerName();
  private cursor = '0-0';

  constructor(
    private readonly source: 'identity' | 'groups' | 'location' | 'media' | 'calls' | 'events' | 'expenses',
    private readonly stream: EventStream,
    private readonly replay: Pick<ValkeyReplay, 'append'> & Partial<Pick<ValkeyReplay, 'recordPolicy'>>,
    private readonly pool: Pool,
    private readonly idleMs = 30_000,
  ) {}

  /** Recover an unfinished delivery before new work; confirm cache append or DLQ before ACK. */
  async tick(): Promise<number> {
    const recovery = await this.stream.recover(this.name, this.cursor, this.idleMs);
    this.cursor = recovery.cursor;
    const entries = [...recovery.entries, ...await this.stream.read(this.name)];
    for (const entry of entries) {
      let invalidation: ReturnType<typeof groupInvalidation> | undefined;
      let policy: DomainPolicyEvent | undefined;
      let unrelated = false;
      try {
        if (Buffer.byteLength(entry.body) > 16_384) throw new Error('Oversized group event');
        const event = JSON.parse(entry.body);
        if (event.source !== this.source) throw new Error('Wrong producer');
        const refreshes = snapshotTypes[this.source]?.includes(event.type);
        if (this.source === 'events' && !refreshes && !['poll.created', 'poll.vote.changed', 'poll.closed'].includes(event.type)) {
          // Existing Events business messages belong to other consumers.
          validateEventEnvelope(event);
          unrelated = true;
        } else if (this.source === 'location' && event.type === 'location.arrival') {
          // Notifications owns arrivals; the point that caused one already refreshed the map.
          validateEventEnvelope(event);
          unrelated = true;
        } else if (this.source === 'groups' &&
          ['invite.created', 'join.requested', 'parent.requested', 'chat.message'].includes(event.type)) {
          // Notifications handles these private inbox events; they do not refresh the circle feed.
          validateEventEnvelope(event);
          unrelated = true;
        } else if (this.source === 'expenses' && event.type === 'policy.changed') {
          // Expenses reports its policy changes for other consumers; screens do not listen for them.
          validateEventEnvelope(event);
          unrelated = true;
        } else if (event.type === 'policy.changed') policy = domainPolicyEvent(event);
        else if (this.source === 'identity' || ((this.source === 'media' || this.source === 'expenses') && !refreshes)) {
          validateEventEnvelope(event);
          // These streams also carry business events owned by other consumer groups.
          // They are never converted into group invalidations by this projection.
          unrelated = true;
        } else invalidation = groupInvalidation(event);
      } catch {
        const consumer = `${groupFeedName}:${this.source}`;
        const attempts = (await this.pool.query<{ attempts: number }>(
          `INSERT INTO realtime.delivery_failures(consumer_name,entry_id,attempts,last_error)
           VALUES($1,$2,1,'PROCESSING_FAILED') ON CONFLICT(consumer_name,entry_id)
           DO UPDATE SET attempts=realtime.delivery_failures.attempts+1 RETURNING attempts`, [consumer, entry.id],
        )).rows[0].attempts;
        if (attempts < 5) continue;
        await this.stream.deadLetter(entry);
        await this.stream.ack(entry.id);
        continue;
      }
      // A cache outage is retried as dependency work, not misclassified as a poison event.
      if (policy) {
        if (!this.replay.recordPolicy) throw new Error('Policy projection unavailable');
        await this.replay.recordPolicy(policy);
      } else if (!unrelated && invalidation) {
        await this.replay.append(invalidation.groupId, invalidation.id, invalidation.kind);
      }
      // The replay effect/dedup is committed atomically in cache before this acknowledgement.
      // Cache reset is recoverable by snapshot; unlike A03 this is not a durable business effect.
      await this.stream.ack(entry.id);
    }
    return entries.length;
  }
}
