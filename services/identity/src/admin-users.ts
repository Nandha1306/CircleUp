import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { permits, type AdminActor } from '../../../packages/member-auth/admin.js';
import { uuid } from '../../../packages/member-auth/server.js';
import { totalsScope, totalsView, type Totals } from '../../../packages/member-auth/totals.js';
import { IdentityError } from './registration/errors.js';
import { SessionQueries } from './sessions/repository.js';

type UserStatus = 'active' | 'suspended';
type AdminUser = { id: string; displayName: string; status: UserStatus };
type UserAction = { action: 'suspend' | 'reinstate'; reason: string };
type UserCursor = { id: string };

function invalid(): IdentityError {
  return new IdentityError(400, 'INVALID_USER_INPUT', 'Invalid user request');
}

function denied(): IdentityError {
  return new IdentityError(403, 'ADMIN_SCOPE_DENIED', 'Scope denied');
}

function parseCursor(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length < 1 || value.length > 256) throw invalid();
  try {
    const bytes = Buffer.from(value, 'base64url');
    if (bytes.toString('base64url') !== value) throw invalid();
    const parsed: unknown = JSON.parse(bytes.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
        Object.keys(parsed).length !== 1 || typeof (parsed as UserCursor).id !== 'string' ||
        !uuid.test((parsed as UserCursor).id)) throw invalid();
    return (parsed as UserCursor).id.toLowerCase();
  } catch {
    throw invalid();
  }
}

function parseLimit(value: unknown): number {
  if (value === undefined) return 25;
  const result = typeof value === 'number' ? value
    : typeof value === 'string' && /^\d{1,3}$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(result) || result < 1 || result > 100) throw invalid();
  return result;
}

function parseQuery(value: unknown): { limit: number; cursor?: string } {
  if (value === undefined) return { limit: 25 };
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const query = value as Record<string, unknown>;
  if (Object.keys(query).some(key => !['limit', 'cursor'].includes(key))) throw invalid();
  return { limit: parseLimit(query.limit), cursor: parseCursor(query.cursor) };
}

function parseAction(value: unknown): UserAction {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const body = value as Record<string, unknown>;
  if (Object.keys(body).length !== 2 || Object.keys(body).some(key => !['action', 'reason'].includes(key)) ||
      (body.action !== 'suspend' && body.action !== 'reinstate') || typeof body.reason !== 'string' ||
      body.reason.length < 1 || body.reason.length > 1000 || !body.reason.trim()) throw invalid();
  return { action: body.action, reason: body.reason.trim() };
}

function userFromRow(row: { id: string; display_name: string; suspended: boolean }): AdminUser {
  return { id: row.id, displayName: row.display_name, status: row.suspended ? 'suspended' : 'active' };
}

/** Scoped user directory and transactional moderation for authorized Identity admins. */
export class AdminUsers {
  constructor(private readonly pool: Pool) {}

  /** Resolve report target labels without copying names into the reports database. */
  async reportNames(actor: AdminActor, value: unknown) {
    if (!permits(actor, 'reports', { type: 'global' })) throw denied();
    const body = value as { ids?: unknown } | null;

    if (
      !body || Object.keys(body).length !== 1 || !Array.isArray(body.ids) ||
      body.ids.length > 100 || body.ids.some(id => typeof id !== 'string' || !uuid.test(id))
    ) throw invalid();

    const { rows } = await this.pool.query<{ id: string; displayName: string }>(
      'SELECT id,display_name AS "displayName" FROM identity.accounts WHERE id=ANY($1::uuid[])',
      [body.ids],
    );

    return { items: rows };
  }

  async list(actor: AdminActor, query: unknown): Promise<{ items: AdminUser[]; nextCursor?: string }> {
    const parsed = parseQuery(query);
    const global = permits(actor, 'users.read', { type: 'global' });
    const regions = [...new Set(actor.grants
      .filter(grant => grant.domain === 'users.read' && grant.type === 'region')
      .map(grant => grant.id!))];
    if (!global && regions.length === 0) throw denied();

    const result = await this.pool.query<{ id: string; display_name: string; suspended: boolean }>(
      `SELECT a.id,a.display_name,a.suspended
       FROM identity.accounts a
       WHERE ($1::boolean OR a.region=ANY($2::text[]))
         AND ($3::uuid IS NULL OR a.id>$3::uuid)
       ORDER BY a.id LIMIT $4`,
      [global, regions, parsed.cursor ?? null, parsed.limit + 1],
    );
    const hasMore = result.rows.length > parsed.limit;
    const rows = result.rows.slice(0, parsed.limit);
    const last = rows.at(-1);
    return {
      items: rows.map(userFromRow),
      ...(hasMore && last ? { nextCursor: Buffer.from(JSON.stringify({ id: last.id })).toString('base64url') } : {}),
    };
  }

  /** Count accounts by the same two statuses as the list. */
  async totals(actor: AdminActor): Promise<Totals> {
    const scope = totalsScope(actor, 'users.read');
    if (!scope) throw denied();

    const {
      rows: [counts],
    } = await this.pool.query<Record<UserStatus, number>>(
      `SELECT
         count(*) FILTER (WHERE NOT suspended)::int AS active,
         count(*) FILTER (WHERE suspended)::int AS suspended
       FROM identity.accounts
       WHERE $1::boolean OR region=ANY($2::text[])`,
      [scope.global, scope.regions],
    );

    return totalsView(scope, counts);
  }

  async moderate(
    actor: AdminActor,
    userId: string,
    key: unknown,
    body: unknown,
    adminIds: ReadonlySet<string>,
    requestId: string,
  ): Promise<AdminUser> {
    if (!uuid.test(userId)) throw invalid();
    if (typeof key !== 'string' || key.length < 16 || key.length > 512) throw invalid();
    if (typeof requestId !== 'string' || !requestId || requestId.length > 200) throw invalid();
    const action = parseAction(body);
    const targetId = userId.toLowerCase();
    const actorId = actor.userId.toLowerCase();
    const actorSessionId = actor.sessionId.toLowerCase();
    const normalizedAdminIds = new Set([...adminIds].map(id => id.toLowerCase()));
    if (action.action === 'suspend' && targetId === actorId) {
      throw new IdentityError(403, 'SELF_SUSPENSION_DENIED', 'Admins cannot suspend themselves');
    }
    const submittedReason = (body as { reason: string }).reason;
    const requestHash = createHash('sha256').update(JSON.stringify({
      targetId, action: action.action, reason: submittedReason,
    })).digest('hex');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`identity:user-moderation:${actorId}:${key}`]);
      if (!actor.grants.some(grant => grant.domain === 'users.moderate')) throw denied();
      const accountIds = [actorId, targetId].sort();
      const accounts = await client.query<{ id: string; region: string; display_name: string; suspended: boolean }>(
        `SELECT id,region,display_name,suspended FROM identity.accounts
         WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [accountIds],
      );
      const target = accounts.rows.find(account => account.id === targetId);
      if (!target) throw new IdentityError(404, 'USER_NOT_FOUND', 'User not found');
      const actorAccount = accounts.rows.find(account => account.id === actorId);
      if (!actorAccount) throw new IdentityError(401, 'INVALID_SESSION', 'Session expired');
      if (actorAccount.suspended) throw new IdentityError(403, 'ACCOUNT_SUSPENDED', 'Suspended admins cannot moderate users');

      const globalModeration = permits(actor, 'users.moderate', { type: 'global' });
      const regionModeration = permits(actor, 'users.moderate', { type: 'region', id: target.region });
      if (!globalModeration && !regionModeration) {
        throw new IdentityError(404, 'USER_NOT_FOUND', 'User not found');
      }
      if (normalizedAdminIds.has(targetId) && !globalModeration) throw denied();

      const sessions = await client.query<{
        id: string; account_id: string; revoked_at: Date | null; active: boolean;
      }>(
        `SELECT id,account_id,revoked_at,expires_at>statement_timestamp() AS active FROM identity.sessions
         WHERE (id=$1 AND account_id=$2) OR (account_id=$3 AND revoked_at IS NULL)
         ORDER BY id FOR UPDATE`, [actorSessionId, actorId, targetId],
      );
      const actorSession = sessions.rows.find(session => session.id === actorSessionId &&
        session.account_id === actorId && session.revoked_at === null && session.active);
      if (!actorSession || actor.expiresAt <= Date.now()) {
        throw new IdentityError(401, 'INVALID_SESSION', 'Session expired');
      }

      const prior = await client.query<{ request_hash: string; target_id: string; response: AdminUser }>(
        `SELECT request_hash,target_id,response FROM identity.user_moderation_idempotency
         WHERE actor_id=$1 AND idempotency_key=$2`, [actorId, key],
      );
      if (prior.rowCount) {
        if (prior.rows[0].request_hash !== requestHash || prior.rows[0].target_id !== targetId) {
          throw new IdentityError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency key was already used');
        }
        await client.query('COMMIT');
        return prior.rows[0].response;
      }

      const currentlySuspended = target.suspended;
      if (action.action === 'suspend' ? currentlySuspended : !currentlySuspended) {
        throw new IdentityError(409, 'INVALID_USER_STATE', 'User status does not allow this action');
      }
      const suspended = action.action === 'suspend';
      await client.query('UPDATE identity.accounts SET suspended=$2 WHERE id=$1', [targetId, suspended]);
      if (suspended) {
        const sessionQueries = new SessionQueries(client);
        const now = new Date();
        for (const session of sessions.rows.filter(row => row.account_id === targetId && row.revoked_at === null)) {
          await sessionQueries.revoke(session.id, now, requestId);
        }
      }
      const response: AdminUser = { id: target.id, displayName: target.display_name, status: suspended ? 'suspended' : 'active' };
      await client.query(
        `INSERT INTO identity.user_moderation_audit(actor_id,target_id,action,reason,request_id)
         VALUES($1,$2,$3,$4,$5)`, [actorId, targetId, action.action, action.reason, requestId],
      );
      await client.query(
        `INSERT INTO identity.user_moderation_idempotency(actor_id,idempotency_key,target_id,request_hash,response)
         VALUES($1,$2,$3,$4,$5)`, [actorId, key, targetId, requestHash, response],
      );
      await client.query('COMMIT');
      return response;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
