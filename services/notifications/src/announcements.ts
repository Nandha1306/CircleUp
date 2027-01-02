import { randomUUID } from 'node:crypto';
import { EventStream } from '../../../packages/events/stream.js';
import { getPool } from './db.js';
import { validate } from './stream.js';

type Announcement = {
  id: string;
  subject: string;
  type: string;
  source: string;
  data: { groupId: string; eventId: string; occurrenceId: string };
};

// Fixed inbox titles: the event's own title never leaves the Events service.
const titles = {
  'event.announce_requested': 'Group event announcement',
  'event.reminder_due': 'Group event reminder',
  'event.updated': 'Group event updated',
  'event.cancelled': 'Group event cancelled',
} as const;

type EventNoticeType = keyof typeof titles;

type CurrentMembers = (groupId: string, causedBy?: string) => Promise<string[]>;

export async function receiveAnnouncement(value: unknown, currentMembers: CurrentMembers) {
  return receiveEventNotification(value, currentMembers, 'event.announce_requested');
}

export async function receiveReminder(value: unknown, currentMembers: CurrentMembers) {
  return receiveEventNotification(value, currentMembers, 'event.reminder_due');
}

/** Tell the other current members that somebody edited or cancelled an event. */
export async function receiveEventChange(value: unknown, currentMembers: CurrentMembers) {
  const cancelled = (value as Announcement | null)?.type === 'event.cancelled';

  return receiveEventNotification(
    value,
    currentMembers,
    cancelled ? 'event.cancelled' : 'event.updated',
  );
}

async function receiveEventNotification(
  value: unknown,
  currentMembers: CurrentMembers,
  type: EventNoticeType,
) {
  const event = value as Announcement;
  if (!validate(value) || event.source !== 'events' || event.type !== type) {
    throw Error('Invalid event notification');
  }
  const { groupId, eventId, occurrenceId } = event.data;
  const db = getPool();
  const ids = [event.id, groupId, eventId, occurrenceId];
  // Redelivery after a lost ACK must still succeed if the group no longer exists.
  const seen = await db.query(`
    SELECT 1 FROM announcement_receipts WHERE envelope_id=$1
      OR (group_id=$2 AND event_id=$3 AND occurrence_id=$4)`, ids);
  if (seen.rowCount) return 0;

  // Earlier local envelopes used the group as subject. Do not guess who
  // sent them or deliver them to the entire roster on recovery.
  if (type === 'event.announce_requested' && event.subject.toLowerCase() === groupId.toLowerCase()) {
    // ACK only after durable quarantine. A database outage still retries.
    await db.query(
      `INSERT INTO announcement_sender_quarantine(envelope_id,group_id,event_id,occurrence_id)
       VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, ids,
    );
    return 0;
  }
  // Announcements and changes come from one person; a scheduled reminder comes from nobody.
  const sender = type === 'event.reminder_due' ? undefined : event.subject;
  const members = await currentMembers(groupId, sender);
  // The unique receipt arbitrates concurrent workers. PostgreSQL rolls it back
  // with every inbox row if even one insert fails.
  const result = await db.query(`
    WITH receipt AS (
      INSERT INTO announcement_receipts(envelope_id,group_id,event_id,occurrence_id)
      VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING group_id
    ), audience AS (SELECT DISTINCT unnest($5::uuid[]) AS user_id)
    INSERT INTO notifications(user_id,kind,title,group_id)
    SELECT a.user_id,$7,$8,r.group_id
    FROM receipt r CROSS JOIN audience a
    LEFT JOIN notification_preferences p ON p.user_id=a.user_id
    WHERE ($6::uuid IS NULL OR a.user_id <> $6::uuid) AND NOT COALESCE(r.group_id=ANY(p.muted_group_ids),false)`,
    [...ids, members, sender ?? null, type, titles[type]]);
  return result.rowCount;
}

export class AnnouncementConsumer {
  private readonly name = randomUUID();
  private readonly stream: EventStream;
  private cursor = '0-0';

  constructor(
    url: string,
    private readonly currentMembers: CurrentMembers,
    private readonly canDeliverReminder: (data: Announcement['data'], publishedAt: number) => Promise<boolean>,
  ) {
    this.stream = new EventStream(url, 'events.events', 'notifications-announcements-v1');
  }

  async tick() {
    await this.stream.ready();
    await this.stream.group();
    const stale = await this.stream.recover(this.name, this.cursor, 60000);
    this.cursor = stale.cursor;
    let acknowledged = 0;
    let failed = false;
    for (const entry of [...stale.entries, ...await this.stream.read(this.name)]) {
      try {
        const value = JSON.parse(entry.body) as Announcement;
        if (!validate(value) || value.source !== 'events') throw Error('Invalid event');
        if (value.type === 'event.announce_requested') {
          await receiveAnnouncement(value, this.currentMembers);
        } else if (value.type === 'event.updated' || value.type === 'event.cancelled') {
          await receiveEventChange(value, this.currentMembers);
        } else if (value.type === 'event.reminder_due') {
          await receiveReminder(value, async groupId => {
            const members = await this.currentMembers(groupId);
            // Record a receipt with no recipients for expired or superseded work.
            // A stream entry id starts with the time Valkey received it.
            return await this.canDeliverReminder(value.data, parseInt(entry.id, 10)) ? members : [];
          });
        }
        await this.stream.ack(entry.id);
        acknowledged++;
      } catch {
        // Leave failed entries pending without blocking other circles.
        failed = true;
      }
    }
    if (failed) throw Error('Announcement pending retry');
    return acknowledged;
  }

  close() { this.stream.close(); }
}
