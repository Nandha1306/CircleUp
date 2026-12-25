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

type CurrentMembers = (groupId: string) => Promise<string[]>;

export async function receiveAnnouncement(value: unknown, currentMembers: CurrentMembers) {
  const event = value as Announcement;
  if (!validate(value) || event.source !== 'events' || event.type !== 'event.announce_requested') {
    throw Error('Invalid announcement');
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
  if (event.subject.toLowerCase() === groupId.toLowerCase()) {
    // ACK only after durable quarantine. A database outage still retries.
    await db.query(
      `INSERT INTO announcement_sender_quarantine(envelope_id,group_id,event_id,occurrence_id)
       VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, ids,
    );
    return 0;
  }
  const members = await currentMembers(groupId);
  // The unique receipt arbitrates concurrent workers. PostgreSQL rolls it back
  // with every inbox row if even one insert fails.
  const result = await db.query(`
    WITH receipt AS (
      INSERT INTO announcement_receipts(envelope_id,group_id,event_id,occurrence_id)
      VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING group_id
    ), audience AS (SELECT DISTINCT unnest($5::uuid[]) AS user_id)
    INSERT INTO notifications(user_id,kind,title,group_id)
    SELECT a.user_id,'event.announce_requested','Group event announcement',r.group_id
    FROM receipt r CROSS JOIN audience a
    LEFT JOIN notification_preferences p ON p.user_id=a.user_id
    WHERE a.user_id <> $6::uuid AND NOT COALESCE(r.group_id=ANY(p.muted_group_ids),false)`,
    [...ids, members, event.subject]);
  return result.rowCount;
}

export class AnnouncementConsumer {
  private readonly name = randomUUID();
  private readonly stream: EventStream;
  private cursor = '0-0';

  constructor(url: string, private readonly currentMembers: CurrentMembers) {
    this.stream = new EventStream(url, 'events.events', 'notifications-announcements-v1');
  }

  async tick() {
    await this.stream.ready();
    await this.stream.group();
    const stale = await this.stream.recover(this.name, this.cursor, 60000);
    this.cursor = stale.cursor;
    let failed = false;
    for (const entry of [...stale.entries, ...await this.stream.read(this.name)]) {
      try {
        const value = JSON.parse(entry.body) as Announcement;
        if (!validate(value) || value.source !== 'events') throw Error('Invalid event');
        if (value.type === 'event.announce_requested') {
          await receiveAnnouncement(value, this.currentMembers);
        }
        await this.stream.ack(entry.id);
      } catch {
        // Leave failed entries pending without blocking other circles.
        failed = true;
      }
    }
    if (failed) throw Error('Announcement pending retry');
  }

  close() { this.stream.close(); }
}
