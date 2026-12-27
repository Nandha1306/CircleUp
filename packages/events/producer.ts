import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { memberMode } from '../member-auth/requests.js';
import { groupInvalidation } from './group.js';

export type Producer = 'groups' | 'location' | 'calls' | 'expenses' | 'events';
export type DomainProducer = Exclude<Producer, 'expenses' | 'events'>;
const tables = {
  groups: 'group_event_outbox',
  location: 'location_event_outbox',
  calls: 'call_event_outbox',
  expenses: 'expense_event_outbox',
  events: 'event_event_outbox',
};

/** Real member mode requires delivery; old isolated fixtures may explicitly keep their original schema. */
export function producerEnabled(): boolean {
  return memberMode() || process.env.GROUP_EVENTS_ENABLED === '1';
}

/** Persist safe invalidation metadata on the business transaction's existing connection. */
export async function queueGroupChange(
  client: PoolClient,
  source: 'groups' | 'location',
  groupId: string,
  detail?: {
    userId: string;
    action: 'joined' | 'removed' | 'left' | 'transferred' | 'organization_changed';
    revision: number;
  },
): Promise<void> {
  if (!producerEnabled()) return;
  const event = {
    id: randomUUID(), type: source === 'groups' ? 'membership.changed' : 'location.changed',
    version: 1, source, occurredAt: new Date().toISOString(), subject: groupId, requestId: randomUUID(),
    data: source === 'groups' ? { groupId, ...detail } : { groupId },
  };
  groupInvalidation(event);
  await client.query(`INSERT INTO ${tables[source]}(id,payload) VALUES($1,$2)`, [event.id, event]);
}

/** Share bounded publisher mechanics without sharing either service's database. */
export class ProducerOutbox {
  constructor(private readonly pool: Pool, private readonly source: Producer) {}

  /** Check migration availability without reading event bodies. */
  async ready(): Promise<void> { await this.pool.query(`SELECT id FROM ${tables[this.source]} LIMIT 0`); }

  /** Lease claims end database locks before the network call; completion is fenced by token. */
  async tick(publish: (body: string) => Promise<unknown>): Promise<number> {
    const token = randomUUID();
    const table = tables[this.source];
    const rows = (await this.pool.query<{ id: string; payload: unknown }>(
      `WITH due AS (SELECT id FROM ${table} WHERE published_at IS NULL AND next_attempt_at<=now()
       AND (lease_until IS NULL OR lease_until<=now()) ORDER BY created_at,id LIMIT 10 FOR UPDATE SKIP LOCKED)
       UPDATE ${table} o SET lease_token=$1,lease_until=now()+interval '60 seconds',attempts=attempts+1
       FROM due WHERE o.id=due.id RETURNING o.id,o.payload`, [token],
    )).rows;
    for (const row of rows) {
      try {
        await publish(JSON.stringify(row.payload));
        await this.pool.query(`UPDATE ${table} SET published_at=now(),lease_token=NULL,lease_until=NULL
          WHERE id=$1 AND lease_token=$2`, [row.id, token]);
      } catch {
        await this.pool.query(`UPDATE ${table} SET lease_token=NULL,lease_until=NULL,
          next_attempt_at=now()+interval '5 seconds' WHERE id=$1 AND lease_token=$2`, [row.id, token]);
      }
    }
    return rows.length;
  }
}
