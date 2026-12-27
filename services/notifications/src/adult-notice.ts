import { randomUUID } from 'node:crypto';
import { becameAdultEvent } from '../../../packages/events/contract.js';
import { EventStream, identityStream } from '../../../packages/events/stream.js';
import { getPool } from './db.js';

// Says "parent links", because a parent who is a member of the same circle still sees it as a member.
const title = 'You are now 18. Parent links no longer give access to your circles.';

/** Turn one "became adult" event into one inbox row; returns how many were added. */
export async function receiveBecameAdult(value: unknown): Promise<number> {
  // This stream also carries sign-outs, sign-in codes and policy changes for other readers.
  if ((value as { type?: unknown } | null)?.type !== 'member.became_adult') return 0;

  const event = becameAdultEvent(value);

  // No circle id: the notice is about the member, so muting a circle cannot hide it.
  const result = await getPool().query(
    `INSERT INTO notifications(event_id,user_id,kind,title)
     VALUES($1,$2,$3,$4)
     ON CONFLICT (event_id,user_id) WHERE event_id IS NOT NULL DO NOTHING`,
    [event.id, event.data.userId, event.type, title],
  );

  return result.rowCount ?? 0;
}

/** Its own consumer group, so other readers of the Identity stream are not affected. */
export class AdultNoticeConsumer {
  private readonly name = randomUUID();
  private readonly stream: EventStream;
  private cursor = '0-0';

  constructor(url: string, private readonly idleMs = 60_000, streamName = identityStream) {
    this.stream = new EventStream(url, streamName, 'notifications-adult-v1');
  }

  /** Retry abandoned entries, then read new ones; an entry is acknowledged only after it is saved. */
  async tick(): Promise<number> {
    await this.stream.ready();
    await this.stream.group();

    const stale = await this.stream.recover(this.name, this.cursor, this.idleMs);
    this.cursor = stale.cursor;

    let failed = false;
    let added = 0;

    for (const entry of [...stale.entries, ...await this.stream.read(this.name)]) {
      try {
        added += await receiveBecameAdult(JSON.parse(entry.body));
        await this.stream.ack(entry.id);
      } catch {
        failed = true;
      }
    }

    if (failed) throw Error('Adult notice pending retry');

    return added;
  }

  /** Drop the queue connection; unfinished entries stay pending. */
  close(): void {
    this.stream.close();
  }
}
