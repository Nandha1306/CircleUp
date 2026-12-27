import { randomUUID } from 'node:crypto';
import { EventStream } from '../../../packages/events/stream.js';
import { getPool } from './db.js';
import { validate } from './stream.js';

type PollClosed = {
  id: string;
  source: string;
  type: string;
  subject: string;
  data: {
    groupId: string;
    pollId: string;
    closedAt: string;
    result: 'winner' | 'tie' | 'no_votes';
    winnerOptionId: string | null;
    closedBy: string | null;
  };
};

export type CurrentPollMembers = (groupId: string, causedBy?: string) => Promise<string[]>;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Validate and atomically fan out one poll closure to its current members who have not muted the circle. */
export async function receivePollClosed(value: unknown, currentMembers: CurrentPollMembers) {
  if (!validate(value)) throw Error('Invalid poll closure event');
  const event = value as PollClosed;
  if (
    event.source !== 'events' || event.type !== 'poll.closed' ||
    !event.data || event.subject !== event.data.pollId
  ) throw Error('Invalid poll closure event');
  const { groupId, pollId, closedAt, closedBy } = event.data;
  if (
    !uuid.test(event.id) || !uuid.test(groupId) || !uuid.test(pollId) ||
    (closedBy !== null && !uuid.test(closedBy)) ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(closedAt) ||
    !Number.isFinite(Date.parse(closedAt))
  ) throw Error('Invalid poll closure event');

  const db = getPool();
  const prior = await db.query(`SELECT 1 FROM poll_closure_receipts
    WHERE envelope_id=$1 OR (group_id=$2 AND poll_id=$3 AND closed_at=$4::timestamptz)`,
  [event.id, groupId, pollId, closedAt]);
  if (prior.rowCount) return 0;

  const members = [...new Set(await currentMembers(groupId, closedBy ?? undefined))];
  if (members.some(id => !uuid.test(id))) throw Error('Invalid eligible member response');

  const result = await db.query(`WITH receipt AS (
      INSERT INTO poll_closure_receipts(envelope_id,group_id,poll_id,closed_at)
      VALUES ($1,$2,$3,$4::timestamptz) ON CONFLICT DO NOTHING RETURNING group_id
    ), audience AS (SELECT DISTINCT unnest($5::uuid[]) AS user_id)
    INSERT INTO notifications(user_id,kind,title,group_id,poll_id)
    SELECT a.user_id,'poll.closed',$6,r.group_id,$7
    FROM receipt r CROSS JOIN audience a
    LEFT JOIN notification_preferences p ON p.user_id=a.user_id
    WHERE ($8::uuid IS NULL OR a.user_id <> $8::uuid)
      AND NOT COALESCE(r.group_id=ANY(p.muted_group_ids),false)`,
  [event.id, groupId, pollId, closedAt, members,
    event.data.result === 'winner' ? 'Poll closed · results are ready' :
      event.data.result === 'tie' ? 'Poll closed · the result is a tie' : 'Poll closed · no votes',
    pollId, closedBy]);
  return result.rowCount;
}

/** Dedicated consumer group keeps poll closure retries independent of other events. */
export class PollInboxConsumer {
  private readonly name = randomUUID();
  private readonly stream: EventStream;
  private cursor = '0-0';

  constructor(url: string, private readonly currentMembers: CurrentPollMembers) {
    this.stream = new EventStream(url, 'events.events', 'notifications-poll-inbox-v1');
  }

  async tick(): Promise<number> {
    await this.stream.ready();
    await this.stream.group();
    const stale = await this.stream.recover(this.name, this.cursor, 60000);
    this.cursor = stale.cursor;
    let failed = false;
    let processed = 0;
    for (const entry of [...stale.entries, ...await this.stream.read(this.name)]) {
      try {
        const value = JSON.parse(entry.body) as unknown;
        if (!validate(value)) throw Error('Invalid event');
        const event = value as { source: string; type: string };
        if (event.source !== 'events') throw Error('Invalid source');
        if (event.type === 'poll.closed') {
          processed += await receivePollClosed(value, this.currentMembers) ?? 0;
        }
        await this.stream.ack(entry.id);
      } catch {
        failed = true;
      }
    }
    if (failed) throw Error('Poll inbox pending retry');
    return processed;
  }

  close() { this.stream.close(); }
}
