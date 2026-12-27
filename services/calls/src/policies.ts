import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { requirePolicyAdmin, memberMode } from '../../../packages/member-auth/requests.js';
import { policyRead, policyMatch } from '../../../packages/server/policy-http.js';
import { transaction } from './calls.js';
import { fail } from './errors.js';

/** What a policy applies to: everyone, one region, or one organization. */
type Scope = { type: 'global' | 'region' | 'organization'; id?: string };

/** Whether calls are allowed, and their size and length limits. */
export type CallPolicy = { enabled: boolean; callMaxParticipants: number; callMaxSeconds: number };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Accept only a well-formed global, region or organization scope. */
function scopeOf(type: unknown, id: unknown): Scope {
  if (type === 'global' && id === undefined) return { type };
  if (type === 'region' && typeof id === 'string' && /^[A-Z]{2}$/.test(id)) return { type, id };

  if (type === 'organization' && typeof id === 'string' && uuid.test(id)) {
    return { type, id: id.toLowerCase() };
  }

  return fail(400, 'INVALID_SCOPE');
}

/** Check the three policy values and their limits. */
export function policyValues(input: unknown): CallPolicy {
  if (!input || typeof input !== 'object' || Object.keys(input).length !== 3) {
    return fail(400, 'INVALID_POLICY');
  }

  const { enabled, callMaxParticipants, callMaxSeconds } = input as CallPolicy;

  if (
    typeof enabled !== 'boolean' ||
    !Number.isSafeInteger(callMaxParticipants) ||
    callMaxParticipants < 1 ||
    callMaxParticipants > 100 ||
    !Number.isSafeInteger(callMaxSeconds) ||
    callMaxSeconds < 1 ||
    callMaxSeconds > 86400
  ) {
    return fail(400, 'INVALID_POLICY');
  }

  return { enabled, callMaxParticipants, callMaxSeconds };
}

/** Return the admin id only if this admin may manage Calls policy at this scope. */
function authorize(request: FastifyRequest, scope: Scope): string {
  if (memberMode()) return requirePolicyAdmin(request, 'calls', scope).userId;
  if (request.headers.authorization !== 'Bearer local-1') return fail(403, 'ADMIN_SCOPE_DENIED');

  return '11111111-1111-4111-8111-111111111111';
}

/** Turn a scope into its database key. */
const keyOf = (scope: Scope) => (scope.type === 'global' ? 'global' : scope.type + ':' + scope.id);

/** Read the scope from a query string, rejecting unknown parameters. */
function queryScope(query: Record<string, unknown>): Scope {
  if (Object.keys(query).some(key => !['scopeType', 'scopeId'].includes(key))) {
    return fail(400, 'INVALID_SCOPE');
  }

  return scopeOf(query.scopeType, query.scopeId);
}

/** Register the admin routes that read, change, list and restore Calls policy. */
export function callPolicyRoutes(app: FastifyInstance, pool: Pool) {
  const path = '/v1/admin/policies/calls';

  app.get(path, async (request, reply) => {
    const scope = queryScope(request.query as Record<string, unknown>);

    authorize(request, scope);

    const {
      rows: [row],
    } = await pool.query('SELECT * FROM call_effective_policy($1,$2)', [
      scope.type === 'region' ? scope.id : null,
      scope.type === 'organization' ? scope.id : null,
    ]);

    const view = { scope, version: 'v' + row.revision, values: row.settings };

    return policyRead(request, reply, view);
  });

  /** Save new values, or restore an earlier version, as a new version. */
  async function save(request: FastifyRequest, rollback: boolean) {
    const body = request.body as {
      scope: Scope;
      values?: unknown;
      version?: unknown;
      expectedVersion: string;
      reason: string;
    };

    const allowed = ['scope', rollback ? 'version' : 'values', 'expectedVersion', 'reason'];

    if (
      !body ||
      !body.scope ||
      Object.keys(body).some(key => !allowed.includes(key)) ||
      Object.keys(body.scope).some(key => !['type', 'id'].includes(key))
    ) {
      return fail(400, 'INVALID_REQUEST');
    }

    const scope = scopeOf(body.scope.type, body.scope.id);
    const actor = authorize(request, scope);
    const conditional = policyMatch(request, body.expectedVersion);
    const key = request.headers['idempotency-key'];

    if (typeof key !== 'string' || key.length < 16 || key.length > 512) {
      return fail(400, 'INVALID_RETRY_KEY');
    }

    if (typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 400) {
      return fail(400, 'INVALID_REASON');
    }

    if (rollback && (typeof body.version !== 'string' || !/^v[1-9][0-9]{0,8}$/.test(body.version))) {
      return fail(400, 'INVALID_VERSION');
    }

    // A restore names a version instead of values, so one retry key cannot serve both.
    const requested = rollback ? { restore: String(body.version) } : policyValues(body.values);

    const hash = createHash('sha256')
      .update(JSON.stringify([scope, body.expectedVersion, body.reason, requested]))
      .digest('hex');

    return transaction(pool, async db => {
      // One policy edit at a time, so two edits of the same version cannot both win.
      await db.query(`SELECT pg_advisory_xact_lock(hashtext('calls:scoped-policy'))`);

      const prior = (
        await db.query('SELECT hash,response FROM call_policy_receipts WHERE actor=$1 AND key=$2', [
          actor,
          key,
        ])
      ).rows[0];

      if (prior) {
        if (prior.hash !== hash) return fail(409, 'IDEMPOTENCY_CONFLICT');
        return prior.response;
      }

      const before = (
        await db.query('SELECT * FROM call_effective_policy($1,$2)', [
          scope.type === 'region' ? scope.id : null,
          scope.type === 'organization' ? scope.id : null,
        ])
      ).rows[0];

      if ('v' + before.revision !== body.expectedVersion) {
        return fail(conditional ? 412 : 409, 'STALE_VERSION');
      }

      let values: CallPolicy;

      if ('restore' in requested) {
        const old = (
          await db.query(
            'SELECT after_values FROM call_scoped_history WHERE scope=$1 AND revision=$2',
            [keyOf(scope), requested.restore.slice(1)],
          )
        ).rows[0];

        if (!old) return fail(404, 'POLICY_VERSION_NOT_FOUND');

        // The limits may have become stricter since this version was saved.
        values = policyValues(old.after_values.values);
      } else {
        values = requested;
      }

      const revision = (await db.query(`SELECT nextval('call_policy_revision_seq') AS revision`))
        .rows[0].revision;

      const previous = { scope, version: 'v' + before.revision, values: before.settings };
      const response = { scope, version: 'v' + revision, values };

      const saved = await db.query(
        `INSERT INTO call_scoped_policy(scope,revision,settings) VALUES($1,$2,$3)
         ON CONFLICT(scope) DO UPDATE SET revision=excluded.revision,settings=excluded.settings RETURNING id`,
        [keyOf(scope), revision, values],
      );

      await db.query(
        `INSERT INTO call_scoped_history(scope,revision,actor_id,reason,before_values,after_values)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [keyOf(scope), revision, actor, body.reason, previous, response],
      );

      await db.query('INSERT INTO call_policy_receipts VALUES($1,$2,$3,$4)', [
        actor,
        key,
        hash,
        response,
      ]);

      const id = randomUUID();

      await db.query('INSERT INTO call_event_outbox(id,payload) VALUES($1,$2)', [
        id,
        {
          id,
          type: 'policy.changed',
          version: 1,
          source: 'calls',
          occurredAt: new Date().toISOString(),
          subject: saved.rows[0].id,
          requestId: request.id,
          data: { policyId: saved.rows[0].id, scope, revision: Number(revision) },
        },
      ]);

      return response;
    });
  }

  app.put(path, request => save(request, false));
  app.post(path + '/rollback', request => save(request, true));

  // Newest first, 100 per page; one extra row is fetched to know if another page exists.
  app.get(path + '/history', async request => {
    const { before, ...query } = request.query as Record<string, unknown>;
    const scope = queryScope(query);

    authorize(request, scope);

    if (before !== undefined && (typeof before !== 'string' || !/^[1-9][0-9]{0,8}$/.test(before))) {
      return fail(400, 'INVALID_CURSOR');
    }

    const { rows } = await pool.query(
      `SELECT id,revision AS version,actor_id AS "actorId",reason,
         before_values AS before,after_values AS after,created_at AS "createdAt"
       FROM call_scoped_history
       WHERE scope=$1 AND ($2::bigint IS NULL OR revision<$2)
       ORDER BY revision DESC LIMIT 101`,
      [keyOf(scope), before ?? null],
    );

    return {
      items: rows.slice(0, 100).map(row => ({ ...row, version: Number(row.version) })),
      ...(rows.length > 100 ? { nextCursor: String(rows[99].version) } : {}),
    };
  });
}
