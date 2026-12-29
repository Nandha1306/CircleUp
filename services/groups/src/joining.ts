import type { PoolClient } from 'pg';
import { getPool } from './db.js';
import { queueGroupChange } from '../../../packages/events/producer.js';

/** The group row held under lock during a change. */
export interface LockedGroup {
  id: string;
  name: string;
  region: string;
  organization_id: string | null;
  is_school: boolean;
}

/** The age and size limits applied to a join. */
export interface JoinPolicy {
  min_size: number;
  min_age: number;
  max_age: number;
  max_size: number;
  revision: string;
}

/** Stop the request with the given HTTP status. */
export function fail(statusCode: number): never {
  throw Object.assign(new Error('Group action denied'), { statusCode });
}

/** Save every change made by the callback, or none of them. */
export async function transaction<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
  const db = await getPool().connect();

  try {
    await db.query('BEGIN');
    const result = await fn(db);

    await db.query('COMMIT');

    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

/** Serialize joins, transfers and removals on the same group before counting seats. */
export async function lock(db: PoolClient, id: string): Promise<LockedGroup> {
  const {
    rows: [group],
  } = await db.query('SELECT * FROM groups WHERE id=$1 FOR UPDATE', [id]);

  if (!group || group.is_disabled) fail(404);

  return group;
}

/** Advance membership version and persist its invalidation before the caller commits. */
export async function bump(
  db: PoolClient,
  id: string,
  userId: string,
  action: 'joined' | 'removed' | 'left' | 'transferred' | 'organization_changed',
): Promise<void> {
  const result = await db.query(
    'UPDATE groups SET membership_revision=membership_revision+1,updated_at=now() WHERE id=$1 RETURNING membership_revision',
    [id],
  );

  await queueGroupChange(db, 'groups', id, {
    userId,
    action,
    revision: Number(result.rows[0].membership_revision),
  });
}

/** Read the age and size rules, and stop them changing until this join is saved. */
export async function joinPolicy(db: PoolClient, group: LockedGroup): Promise<JoinPolicy> {
  await db.query("SELECT pg_advisory_xact_lock_shared(hashtext('groups:scoped-policy'))");

  const {
    rows: [policy],
  } = await db.query<JoinPolicy>(
    `SELECT (p.settings->>'groupMin')::int AS min_size,
            (p.settings->>'joinAgeMin')::int AS min_age,(p.settings->>'joinAgeMax')::int AS max_age,
            (p.settings->>'groupMax')::int AS max_size,p.revision
     FROM group_effective_policy($1,$2) p`,
    [group.region, group.organization_id],
  );

  return policy;
}

/** Refuse a join when the group is full or the person is already in it. */
export async function requireSeat(
  db: PoolClient,
  id: string,
  userId: string,
  policy: JoinPolicy,
): Promise<void> {
  const {
    rows: [seats],
  } = await db.query<{ used: number; joined: boolean }>(
    `SELECT count(*)::int AS used,COALESCE(bool_or(user_id=$2),false) AS joined
     FROM memberships WHERE group_id=$1 AND status='active'`,
    [id, userId],
  );

  if (seats.joined || seats.used >= policy.max_size) fail(409);
}

/** Make the person an active member again or for the first time. */
export async function addMember(db: PoolClient, id: string, userId: string): Promise<void> {
  const added = await db.query(
    `INSERT INTO memberships(group_id,user_id,role) VALUES($1,$2,'member')
     ON CONFLICT(group_id,user_id) DO UPDATE SET status='active',role='member',joined_at=now(),updated_at=now()
     WHERE memberships.status!='active'`,
    [id, userId],
  );

  if (!added.rowCount) fail(409);
  await bump(db, id, userId, 'joined');
}
