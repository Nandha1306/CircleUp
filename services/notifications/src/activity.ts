import { randomUUID } from 'node:crypto';
import { validateEventEnvelope } from '../../../packages/events/contract.js';
import { EventStream } from '../../../packages/events/stream.js';
import { getPool } from './db.js';

export type ActivitySource = 'expenses' | 'media' | 'groups';
export type CurrentActivityMembers = (groupId: string, causedBy: string) => Promise<string[]>;
export type ActivityLookups = {
  isOwner?: (groupId: string, userId: string) => Promise<boolean>;
  parents?: (childId: string) => Promise<string[]>;
  inviteRecipient?: (inviteId: string) => Promise<string | undefined>;
};

// No amount, name or photo: a notice only says that something happened.
const titles = {
  'expense.created': 'New expense in your circle',
  'settlement.confirmed': 'Your payment was confirmed',
  'photo.ready': 'New photos in your circle',
  'membership.changed': 'Someone joined your circle',
  'join.requested': 'A person is waiting to join your circle',
  'parent.requested': 'A child is waiting for your approval',
  'invite.created': 'You have a new circle invitation',
  'chat.message': 'New messages in your circle',
} as const;
const producers: Partial<Record<keyof typeof titles, ActivitySource>> = {
  'expense.created': 'expenses',
  'settlement.confirmed': 'expenses',
  'photo.ready': 'media',
  'membership.changed': 'groups',
  'join.requested': 'groups',
  'parent.requested': 'groups',
  'invite.created': 'groups',
  'chat.message': 'groups',
};

type ActivityEvent = {
  id: string;
  type: keyof typeof titles;
  source: string;
  subject: string;
  data: {
    groupId: string;
    actorId?: string;
    payerId?: string;
    userId?: string;
    action?: string;
    ownerId?: string;
    joinRequestId?: string;
    approvalId?: string;
    inviteId?: string;
    channel?: string;
    activeReaderIds?: string[];
    caughtUpIds?: string[];
  };
};

/** Turn one expense, payment or photo event into inbox rows; returns how many were added. */
export async function receiveActivity(
  value: unknown,
  source: ActivitySource,
  currentMembers: CurrentActivityMembers,
  lookups: ActivityLookups = {},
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
  let audience: string[];

  if (source === 'groups') {
    if (event.type === 'membership.changed') {
      const { userId, action } = event.data;
      if (!userId || (action !== 'joined' && action !== 'removed')) return 0;
      if (action === 'removed') {
        audience = [userId];
      } else {
        const members = await currentMembers(groupId, userId);
        audience = members.filter(id => id !== userId);
      }
    } else if (event.type === 'chat.message') {
      if (!actorId) return 0;
      // Groups leaves out anyone who blocked the sender.
      const members = await currentMembers(groupId, actorId);
      audience = members.filter(id => id !== actorId && !event.data.activeReaderIds?.includes(id));
    } else if (event.type === 'join.requested') {
      const { ownerId } = event.data;
      if (!ownerId) return 0;
      if (!lookups.isOwner) throw Error('Owner lookup unavailable');
      audience = await lookups.isOwner(groupId, ownerId) ? [ownerId] : [];
    } else if (event.type === 'parent.requested') {
      if (!event.data.userId) return 0;
      if (!lookups.parents) throw Error('Parent lookup unavailable');
      audience = await lookups.parents(event.data.userId);
    } else if (event.type === 'invite.created') {
      if (event.data.channel !== 'email' || !event.data.inviteId) return 0;
      if (!lookups.inviteRecipient) throw Error('Invite account lookup unavailable');
      const recipient = await lookups.inviteRecipient(event.data.inviteId);
      audience = recipient ? [recipient] : [];
    } else {
      return 0;
    }
  } else {
    // Events written before these fields existed get no notice and are not retried.
    if (!actorId || (payment && !payerId)) return 0;

    // Groups leaves out anyone who blocked the actor or has left the circle.
    const members = await currentMembers(groupId, actorId);
    audience = members.filter(id => (payment ? id === payerId : id !== actorId));
  }

  audience = [...new Set(audience)];

  // Someone who has read the chat since their last notice needs a fresh one for this message.
  if (event.type === 'chat.message' && event.data.caughtUpIds?.length) {
    await getPool().query(
      `UPDATE notifications SET is_read=true
       WHERE group_id=$1 AND kind='chat.message' AND NOT is_read AND user_id=ANY($2::uuid[])
         AND event_id IS DISTINCT FROM $3::uuid`,
      [groupId, event.data.caughtUpIds, event.id],
    );
  }

  // One unread photo or chat notice per circle is enough, so twenty uploads make one.
  // shortcut: two workers handling the same circle at once could add two; lock per circle if scaled out.
  const result = await getPool().query(
    `INSERT INTO notifications(event_id,user_id,kind,title,group_id)
     SELECT $1::uuid,a.user_id,$2::text,$3,$4::uuid FROM unnest($5::uuid[]) AS a(user_id)
     WHERE NOT EXISTS (
         SELECT 1 FROM notification_preferences p
         WHERE p.user_id=a.user_id AND $4::uuid=ANY(p.muted_group_ids))
       AND NOT ($2::text IN ('photo.ready','chat.message') AND EXISTS (
         SELECT 1 FROM notifications n
         WHERE n.user_id=a.user_id AND n.group_id=$4::uuid AND n.kind=$2::text AND NOT n.is_read))
     ON CONFLICT (event_id,user_id) WHERE event_id IS NOT NULL DO NOTHING`,
    [
      event.id,
      event.type,
      event.type === 'membership.changed' && event.data.action === 'removed'
        ? 'You were removed from your circle'
        : titles[event.type],
      groupId,
      audience,
    ],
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
    private readonly lookups: ActivityLookups = {},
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
        added += await receiveActivity(
          JSON.parse(entry.body),
          this.source,
          this.currentMembers,
          this.lookups,
        );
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
