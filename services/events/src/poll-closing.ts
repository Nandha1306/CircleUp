import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { validateEventEnvelope } from '../../../packages/events/contract.js';
import type { PollOption } from './polls.js';

export type PollResult = 'winner' | 'tie' | 'no_votes';
export type Closure = {
  closedAt: string;
  result: PollResult;
  winnerOptionId: string | null;
  tiedOptionIds: string[];
};

/** The caller holds the poll row lock, shared with vote writers. */
export async function lockPoll(client: PoolClient, groupId: string, pollId: string) {
  const result = await client.query<{ creator_id: string }>(
    'SELECT creator_id FROM group_polls WHERE group_id=$1 AND id=$2 FOR UPDATE',
    [groupId, pollId],
  );
  if (!result.rowCount) throw Error('poll_not_found');
  return result.rows[0];
}

/** Freeze counts once under the lock. The deployment cutoff is durable across restarts. */
export async function closeLocked(client: PoolClient, groupId: string, pollId: string, actor: string | null) {
  const status = await client.query<{
    closed_at: string | null; due: boolean; silent: boolean; now: string;
  }>(`SELECT p.closed_at, p.closes_at<=clock_timestamp() AS due,
      p.closes_at<d.cutoff AS silent,
      to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS now
    FROM group_polls p CROSS JOIN poll_closure_deployment d
    WHERE p.id=$1 AND d.singleton=true`, [pollId]);
  if (!status.rowCount) throw Error('closure_unavailable');
  const current = status.rows[0];
  if (current.closed_at) return;
  if (!actor && !current.due) return;

  const counts = await client.query<PollOption>(`SELECT a.id,a.label,count(b.user_id)::int AS votes
    FROM group_poll_options a LEFT JOIN group_poll_votes b
      ON b.poll_id=a.poll_id AND b.option_id=a.id
    WHERE a.poll_id=$1 GROUP BY a.id,a.label,a.position ORDER BY a.position`, [pollId]);
  const options = counts.rows;
  const highest = Math.max(0, ...options.map(option => option.votes));
  const leaders = highest ? options.filter(option => option.votes === highest).map(option => option.id) : [];
  const result: PollResult = !highest ? 'no_votes' : leaders.length === 1 ? 'winner' : 'tie';
  const winnerOptionId = result === 'winner' ? leaders[0] : null;
  const tiedOptionIds = result === 'tie' ? leaders : [];

  await client.query(`UPDATE group_polls SET closed_at=$2::timestamptz,final_result=$3,
    winner_option_id=$4,tied_option_ids=$5::jsonb,final_options=$6::jsonb WHERE id=$1`,
    [pollId, current.now, result, winnerOptionId, JSON.stringify(tiedOptionIds), JSON.stringify(options)]);

  if (current.silent) return;
  const event = {
    id: randomUUID(), type: 'poll.closed', version: 1, source: 'events',
    occurredAt: current.now, subject: pollId, requestId: randomUUID(),
    data: {
      groupId, pollId, closedAt: current.now, result, winnerOptionId,
      closedBy: actor,
    },
  };
  validateEventEnvelope(event);
  await client.query('INSERT INTO event_event_outbox(id,payload) VALUES($1,$2)', [event.id, event]);
}

/** Each poll is a separate transaction so a failed closure can be retried safely. */
export async function closeDuePolls(pool: Pool, limit = 50): Promise<number> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw Error('invalid_input');
  let processed = 0;
  for (let i = 0; i < limit; i++) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const due = await client.query<{ id: string; group_id: string }>(`
        SELECT id,group_id FROM group_polls
        WHERE closed_at IS NULL AND closes_at<=clock_timestamp()
        ORDER BY closes_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`);
      if (!due.rowCount) {
        await client.query('COMMIT');
        break;
      }
      const poll = due.rows[0];
      await closeLocked(client, poll.group_id, poll.id, null);
      await client.query('COMMIT');
      processed++;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  return processed;
}
