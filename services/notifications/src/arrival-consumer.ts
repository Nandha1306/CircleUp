import { randomUUID } from 'node:crypto';
import { validateEventEnvelope } from '../../../packages/events/contract.js';
import { EventStream } from '../../../packages/events/stream.js';
import { fanoutArrivalEvent, insertArrivalInboxNotification } from './arrival.js';
import type { ArrivalChecks } from './arrival-checks.js';
import { getPool } from './db.js';

/** Has this person muted the circle? */
async function isMuted(groupId: string, userId: string): Promise<boolean> {
  const result = await getPool().query(
    'SELECT 1 FROM notification_preferences WHERE user_id=$1 AND $2=ANY(muted_group_ids)',
    [userId, groupId],
  );

  return Boolean(result.rowCount);
}

/** Turns arrival events into inbox rows, with its own place in Location's stream. */
export class ArrivalConsumer {
  private readonly name = randomUUID();
  private readonly stream: EventStream;
  private cursor = '0-0';

  constructor(
    url: string,
    private readonly members: (groupId: string, causedBy: string) => Promise<string[]>,
    private readonly checks: Pick<ArrivalChecks, 'isCurrent'>,
  ) {
    this.stream = new EventStream(url, 'location.events', 'notifications-arrivals-v1');
  }

  /** Handle waiting events; one that fails stays queued and is retried after a minute. */
  async tick(): Promise<number> {
    await this.stream.ready();
    await this.stream.group();
    const stale = await this.stream.recover(this.name, this.cursor, 60_000);
    this.cursor = stale.cursor;
    let count = 0;
    let failed = false;

    for (const entry of [...stale.entries, ...(await this.stream.read(this.name))]) {
      try {
        const value: unknown = JSON.parse(entry.body);
        validateEventEnvelope(value);

        // The same stream also carries live map updates, which are not for the inbox.
        if ((value as { type: string }).type === 'location.arrival') {
          count += await fanoutArrivalEvent(value, {
            listEligibleGroupMembers: this.members,
            isCurrent: (event, userId) => this.checks.isCurrent(event, userId),
            isMuted,
            insertInbox: insertArrivalInboxNotification,
          });
        }

        await this.stream.ack(entry.id);
      } catch {
        failed = true;
      }
    }

    if (failed) throw Error('Arrival pending retry');

    return count;
  }

  /** Close the stream connection. */
  close(): void {
    this.stream.close();
  }
}
