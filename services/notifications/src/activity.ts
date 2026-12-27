import { randomUUID } from 'node:crypto';
import { validateEventEnvelope } from '../../../packages/events/contract.js';
import { EventStream } from '../../../packages/events/stream.js';
import { getPool } from './db.js';

export type ActivitySource = 'expenses' | 'media';
export type CurrentActivityMembers = (groupId: string, causedBy: string) => Promise<string[]>;

// No amount, name or photo: a notice only says that something happened.
const titles = {
  'expense.created': 'New expense in your circle',
  'settlement.confirmed': 'Your payment was confirmed',
  'photo.ready': 'New photos in your circle',
} as const;
const producers: Record<keyof typeof titles, ActivitySource> = {
  'expense.created': 'expenses',
  'settlement.confirmed': 'expenses',
  'photo.ready': 'media',
};

type ActivityEvent = {
  id: string;
  type: keyof typeof titles;
  source: string;
  subject: string;
  data: { groupId: string; actorId?: string; payerId?: string };
};

/** Turn one expense, payment or photo event into inbox rows; returns how many were added. */
export async function receiveActivity(
  value: unknown,
  source: ActivitySource,
  currentMembers: CurrentActivityMembers,
): Promise<number> {
  validateEventEnvelope(value);
  const event = value as ActivityEvent;
  if (event.source !== source) throw Error('Invalid source');
  if (!Object.hasOwn(titles, event.type)) return 0;
  if (producers[event.type] !== source || event.subject !== event.data.groupId) {
    throw Error('Invalid activity event');
  }

  const { groupId, actorId, payerId } = event.data;
  const payment = event.type === 'settlement.confirmed';
  // Events written before these fields existed get no notice and are not retried.
  if (!actorId || (payment && !payerId)) return 0;

  // Groups already leaves out anyone who blocked the actor or has left the circle.
  const members = await currentMembers(groupId, actorId);
  const audience = [...new Set(members)].filter(id => (payment ? id === payerId : id !== actorId));

  // One unread photo notice per circle is enough, so twenty uploads make one.
  // shortcut: two workers handling the same circle at once could add two; lock per circle if scaled out.
  const result = await getPool().query(
    `INSERT INTO notifications(event_id,user_id,kind,title,group_id)
     SELECT $1::uuid,a.user_id,$2::text,$3,$4::uuid FROM unnest($5::uuid[]) AS a(user_id)
     WHERE NOT EXISTS (
         SELECT 1 FROM notification_preferences p
         WHERE p.user_id=a.user_id AND $4::uuid=ANY(p.muted_group_ids))
       AND NOT ($2::text='photo.ready' AND EXISTS (
         SELECT 1 FROM notifications n
         WHERE n.user_id=a.user_id AND n.group_id=$4::uuid AND n.kind=$2::text AND NOT n.is_read))
     ON CONFLICT (event_id,user_id) WHERE event_id IS NOT NULL DO NOTHING`,
    [event.id, event.type, titles[event.type], groupId, audience],
  );
  return result.rowCount ?? 0;
}

/** Its own consumer group, so other readers of the same stream are not affected. */
export class ActivityConsumer {
  private readonly name = randomUUID();
  private readonly stream: EventStream;
  private cursor = '0-0';

  constructor(
    url: string,
    private readonly source: ActivitySource,
    private readonly currentMembers: CurrentActivityMembers,
    private readonly idleMs = 60_000,
  ) {
    this.stream = new EventStream(url, `${source}.events`, 'notifications-activity-v1');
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
        added += await receiveActivity(JSON.parse(entry.body), this.source, this.currentMembers);
        await this.stream.ack(entry.id);
      } catch {
        failed = true;
      }
    }
    if (failed) throw Error('Activity notice pending retry');
    return added;
  }

  /** Drop the queue connection; unfinished entries stay pending. */
  close(): void {
    this.stream.close();
  }
}
