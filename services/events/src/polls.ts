import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { closeLocked, lockPoll, type Closure } from './poll-closing.js';
import { validateEventEnvelope } from '../../../packages/events/contract.js';

export type PollInput = { question: string; options: string[]; closesAt: string };
export type PollOption = { id: string; label: string; votes: number };
export type Poll = {
  id: string;
  question: string;
  closesAt: string;
  createdAt: string;
  state: 'open' | 'expired' | 'closed';
  closedAt?: string;
  result?: Closure['result'];
  winnerOptionId?: string | null;
  tiedOptionIds?: string[];
  options: PollOption[];
  totalVotes: number;
  myOptionId: string | null;
};
export type PollPage = { items: Poll[]; nextCursor?: string };
export type PollVote = { optionId: string };

type PollRow = {
  id: string; question: string; closes_at: string; created_at: string;
  cursor_time: string; expired: boolean; options: PollOption[]; my_option_id: string | null;
  closed_at: string | null; final_result: Closure['result'] | null;
  winner_option_id: string | null; tied_option_ids: string[] | null;
};
type Db = Pool | PoolClient;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const stamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const microStamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/;

/** Require a real UTC millisecond timestamp with a PostgreSQL-compatible year. */
export function validPollTime(value: string): boolean {
  if (!stamp.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === value;
}

const selection = `SELECT p.id, p.question,
  to_char(p.closes_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS closes_at,
  to_char(p.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
  to_char(p.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time,
  p.closes_at <= clock_timestamp() AS expired, v.option_id AS my_option_id,
  to_char(p.closed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS closed_at,
  p.final_result,p.winner_option_id,p.tied_option_ids,
  COALESCE(p.final_options,o.options,'[]'::jsonb) AS options
  FROM group_polls p
  LEFT JOIN group_poll_votes v ON v.poll_id=p.id AND v.user_id=$2
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('id', x.id, 'label', x.label, 'votes', x.votes)
      ORDER BY x.position) AS options
    FROM (SELECT a.id,a.label,a.position,count(b.user_id)::int AS votes
      FROM group_poll_options a LEFT JOIN group_poll_votes b
        ON b.poll_id=a.poll_id AND b.option_id=a.id
      WHERE a.poll_id=p.id GROUP BY a.id,a.label,a.position) x
  ) o ON true`;

function encode(row: PollRow): Poll {
  return {
    id: row.id, question: row.question, closesAt: row.closes_at, createdAt: row.created_at,
    state: row.closed_at ? 'closed' : row.expired ? 'expired' : 'open', options: row.options,
    ...(row.closed_at ? {
      closedAt: row.closed_at, result: row.final_result!,
      winnerOptionId: row.winner_option_id, tiedOptionIds: row.tied_option_ids!,
    } : {}),
    totalVotes: row.options.reduce((sum, option) => sum + option.votes, 0),
    myOptionId: row.my_option_id,
  };
}

async function read(
  db: Db,
  groupId: string,
  pollId: string,
  userId: string,
  closedOnly = false,
): Promise<Poll> {
  const result = await db.query<PollRow>(
    selection + ' WHERE p.group_id=$1 AND p.id=$3',
    [groupId, userId, pollId],
  );
  if (!result.rowCount) throw new Error('poll_not_found');
  if (closedOnly && !result.rows[0].closed_at) throw new Error('denied');
  return encode(result.rows[0]);
}

function cursorFor(groupId: string, row: PollRow): string {
  return Buffer.from(JSON.stringify([groupId, row.cursor_time, row.id])).toString('base64url');
}

function parseCursor(cursor: string, groupId: string): [string, string] {
  try {
    if (cursor.length > 256 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw Error();
    const bytes = Buffer.from(cursor, 'base64url');
    if (bytes.toString('base64url') !== cursor) throw Error();
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    if (!Array.isArray(value) || value.length !== 3 || value[0] !== groupId ||
        typeof value[1] !== 'string' || !microStamp.test(value[1]) ||
        !validPollTime(value[1].slice(0, 23) + 'Z') ||
        typeof value[2] !== 'string' || !uuid.test(value[2]) ||
        Buffer.from(JSON.stringify(value)).toString('base64url') !== cursor) throw Error();
    return [value[1], value[2]];
  } catch { throw new Error('invalid_cursor'); }
}

/** Store only public invalidation metadata with the transaction's durable event ID. */
async function queue(client: PoolClient, type: 'poll.created' | 'poll.vote.changed', groupId: string, pollId: string) {
  const event = {
    id: randomUUID(), type, version: 1, source: 'events', occurredAt: new Date().toISOString(),
    subject: pollId, requestId: randomUUID(), data: { groupId, pollId },
  };
  validateEventEnvelope(event);
  await client.query('INSERT INTO event_event_outbox(id,payload) VALUES($1,$2)', [event.id, event]);
}

export class PollRepository {
  constructor(private readonly pool: Pool) {}

  get(groupId: string, pollId: string, userId: string, closedOnly = false) {
    return read(this.pool, groupId, pollId, userId, closedOnly);
  }

  async list(
    groupId: string,
    userId: string,
    limit: number,
    cursor?: string,
    closedOnly = false,
  ): Promise<PollPage> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('invalid_input');
    const [time, id] = cursor === undefined ? [null, null] : parseCursor(cursor, groupId);
    const result = await this.pool.query<PollRow>(selection + `
      WHERE p.group_id=$1
        AND (NOT $6::boolean OR p.closed_at IS NOT NULL)
        AND ($3::timestamptz IS NULL OR (p.created_at,p.id)<($3::timestamptz,$4::uuid))
      ORDER BY p.created_at DESC,p.id DESC LIMIT $5`, [groupId, userId, time, id, limit + 1, closedOnly]);
    const rows = result.rows.slice(0, limit);
    const last = rows.at(-1);
    return {
      items: rows.map(encode),
      ...(result.rows.length > limit && last ? { nextCursor: cursorFor(groupId, last) } : {}),
    };
  }

  private async write(
    userId: string, key: string, payload: unknown, action: (client: PoolClient) => Promise<Poll>,
    authorizeLocked?: (client: PoolClient) => Promise<void>,
  ): Promise<Poll> {
    if (key.length < 16 || key.length > 512 || key.includes('\0')) throw new Error('invalid_input');
    const hash = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['poll:' + userId + ':' + key]);
      if (authorizeLocked) await authorizeLocked(client);
      const prior = await client.query<{ request_hash: string; response: Poll }>(
        'SELECT request_hash,response FROM group_poll_receipts WHERE user_id=$1 AND idempotency_key=$2', [userId, key],
      );
      if (prior.rowCount) {
        if (prior.rows[0].request_hash !== hash) throw new Error('poll_conflict');
        await client.query('COMMIT');
        return prior.rows[0].response;
      }
      const result = await action(client);
      await client.query(
        'INSERT INTO group_poll_receipts(user_id,idempotency_key,request_hash,response) VALUES($1,$2,$3,$4)',
        [userId, key, hash, result],
      );
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  create(groupId: string, userId: string, key: string, input: PollInput): Promise<Poll> {
    return this.write(userId, key, ['create', groupId, input], async client => {
      const inserted = await client.query<{ id: string }>(
        'INSERT INTO group_polls(group_id,question,closes_at,creator_id) SELECT $1,$2,$3::timestamptz,$4 WHERE $3::timestamptz>clock_timestamp() RETURNING id',
        [groupId, input.question, input.closesAt, userId],
      );
      if (!inserted.rowCount) throw new Error('invalid_input');
      const id = inserted.rows[0].id;
      for (const [position, label] of input.options.entries()) {
        await client.query('INSERT INTO group_poll_options(poll_id,position,label) VALUES($1,$2,$3)', [id, position, label]);
      }
      await queue(client, 'poll.created', groupId, id);
      return read(client, groupId, id, userId);
    });
  }

  close(groupId: string, pollId: string, userId: string, role: string, key: string): Promise<Poll> {
    return this.write(userId, key, ['close', groupId, pollId], async client => {
      await closeLocked(client, groupId, pollId, userId);
      return read(client, groupId, pollId, userId);
    }, async client => {
      const poll = await lockPoll(client, groupId, pollId);
      if (role !== 'owner' && poll.creator_id !== userId) throw Error('denied');
    });
  }

  vote(groupId: string, pollId: string, userId: string, key: string, optionId: string): Promise<Poll> {
    return this.write(userId, key, ['vote', groupId, pollId, optionId], async client => {
      const locked = await client.query('SELECT id FROM group_polls WHERE group_id=$1 AND id=$2 FOR UPDATE', [groupId, pollId]);
      if (!locked.rowCount) throw new Error('poll_not_found');
      // Check wall-clock time after acquiring the lock, including time spent waiting.
      const status = await client.query<{ expired: boolean }>(
        'SELECT closes_at<=clock_timestamp() OR closed_at IS NOT NULL AS expired FROM group_polls WHERE id=$1', [pollId],
      );
      if (status.rows[0].expired) throw new Error('poll_expired');
      const option = await client.query('SELECT id FROM group_poll_options WHERE poll_id=$1 AND id=$2', [pollId, optionId]);
      if (!option.rowCount) throw new Error('poll_option_not_found');
      const changed = await client.query(
        `INSERT INTO group_poll_votes(poll_id,user_id,option_id) VALUES($1,$2,$3)
         ON CONFLICT(poll_id,user_id) DO UPDATE SET option_id=EXCLUDED.option_id,updated_at=clock_timestamp()
         WHERE group_poll_votes.option_id<>EXCLUDED.option_id RETURNING poll_id`, [pollId, userId, optionId],
      );
      if (changed.rowCount) await queue(client, 'poll.vote.changed', groupId, pollId);
      return read(client, groupId, pollId, userId);
    });
  }
}
