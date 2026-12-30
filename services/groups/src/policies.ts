import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { requirePolicyAdmin, memberMode } from '../../../packages/member-auth/requests.js';
import { policyRead, policyMatch } from '../../../packages/server/policy-http.js';
import { getPool } from './db.js';

/** What a policy applies to: everyone, one region, or one organization. */
type Scope = { type: 'global' | 'region' | 'organization'; id?: string };

/** Group size and join-age limits plus the chat feature switch. */
export type Values = {
  groupMin: number;
  groupMax: number;
  joinAgeMin: number;
  joinAgeMax: number;
  chatEnabled: boolean;
};
// Under-18 members are safe here because Identity gives a normal login only after a parent approves.
const YOUNGEST_JOIN_AGE = 13;

/** Stop the request with the given HTTP status. */
function fail(statusCode: number): never {
  throw Object.assign(new Error('Policy request denied'), { statusCode });
}

/** Validate the scope type and id sent by the caller; anything else is a 400. */
function scopeOf(type: unknown, id: unknown): Scope {
  if (type === 'global' && id === undefined) return { type };
  if (type === 'region' && typeof id === 'string' && /^[A-Z]{2}$/.test(id)) return { type, id };

  if (
    type === 'organization' &&
    typeof id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  ) {
    return { type, id: id.toLowerCase() };
  }

  return fail(400);
}

/** Return the admin's id if they may manage this scope, else refuse. */
function authorize(request: FastifyRequest, scope: Scope) {
  if (memberMode()) return requirePolicyAdmin(request, 'groups', scope).userId;
  if (request.headers.authorization !== 'Bearer local-1') return fail(403);

  return '11111111-1111-4111-8111-111111111111';
}

/** The single database key for a scope, for example "region:IN". */
const keyOf = (scope: Scope) => scope.type === 'global' ? 'global' : scope.type + ':' + scope.id;

/** Validate current values; a missing legacy chat field alone defaults on for rollback. */
export function valuesOf(input: unknown, allowLegacyChat = false): Values {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail(400);
  const raw = input as Record<string, unknown>;
  const names = Object.keys(raw);
  const legacy = allowLegacyChat && !Object.hasOwn(raw, 'chatEnabled');
  if (names.length !== (legacy ? 4 : 5) || names.some(name => ![
    'groupMin', 'groupMax', 'joinAgeMin', 'joinAgeMax', 'chatEnabled',
  ].includes(name))) return fail(400);
  const { groupMin, groupMax, joinAgeMin, joinAgeMax } = raw as unknown as Omit<Values, 'chatEnabled'>;
  const chatEnabled = legacy ? true : raw.chatEnabled;

  if (
    ![groupMin, groupMax, joinAgeMin, joinAgeMax].every(Number.isSafeInteger) ||
    groupMin < 1 ||
    groupMax < groupMin ||
    groupMax > 2147483647 ||
    joinAgeMin < YOUNGEST_JOIN_AGE ||
    joinAgeMax < joinAgeMin ||
    joinAgeMax > 120 ||
    typeof chatEnabled !== 'boolean'
  ) {
    return fail(400);
  }

  return { groupMin, groupMax, joinAgeMin, joinAgeMax, chatEnabled };
}

/** Admin endpoints to read, update, roll back and audit the group policy. */
export function groupPolicyRoutes(app: FastifyInstance) {
  const path = '/v1/admin/policies/groups';

  /** The policy in force for a scope, including values inherited from wider scopes. */
  async function read(scope: Scope) {
    const result = await getPool().query('SELECT * FROM group_effective_policy($1,$2)', [
      scope.type === 'region' ? scope.id : null,
      scope.type === 'organization' ? scope.id : null,
    ]);

    return {
      scope,
      version: 'v' + result.rows[0].revision,
      values: result.rows[0].settings as Values,
    };
  }

  /** Read the scope from the query string, rejecting unknown parameters. */
  function queryScope(request: FastifyRequest) {
    const q = request.query as Record<string, string>;

    if (Object.keys(q).some(key => !['scopeType', 'scopeId', 'before'].includes(key))) {
      return fail(400);
    }

    return scopeOf(q.scopeType, q.scopeId);
  }

  app.get(path, async (request, reply) => {
    const scope = queryScope(request);

    authorize(request, scope);

    return policyRead(request, reply, await read(scope));
  });

  /** Save a new policy, or restore an old version, with history and an event in one transaction. */
  async function update(request: FastifyRequest, rollback: boolean) {
    const body = request.body as {
      scope: Scope;
      values: Values;
      expectedVersion: string;
      reason: string;
      version?: string;
    };

    if (!body || !body.scope || Object.keys(body.scope).some(key => !['type', 'id'].includes(key))) {
      return fail(400);
    }

    const scope = scopeOf(body.scope?.type, body.scope?.id);
    const actor = authorize(request, scope);

    if (
      !/^v(0|[1-9][0-9]{0,8})$/.test(body.expectedVersion) ||
      typeof body.reason !== 'string' ||
      !body.reason.trim() ||
      body.reason.length > 400
    ) {
      return fail(400);
    }

    const conditional = policyMatch(request, body.expectedVersion);
    const key = request.headers['idempotency-key'];
    if (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{16,128}$/.test(key)) return fail(400);
    if (rollback && !/^v[1-9][0-9]{0,8}$/.test(body.version ?? '')) return fail(400);
    const values = rollback ? undefined : valuesOf(body.values);

    // Fingerprint of the request, so a reused idempotency key with different input is rejected.
    const hash = createHash('sha256')
      .update(JSON.stringify([scope, body.expectedVersion, body.reason, values, body.version]))
      .digest('hex');

    const db = await getPool().connect();

    try {
      await db.query('BEGIN');

      // One policy write at a time, so the version check below cannot race.
      await db.query("SELECT pg_advisory_xact_lock(hashtext('groups:scoped-policy'))");

      const receipt = (
        await db.query(
          'SELECT hash,response FROM group_policy_receipts WHERE actor=$1 AND key=$2',
          [actor, key],
        )
      ).rows[0];

      // A retry of a finished request gets the same answer and changes nothing.
      if (receipt) {
        if (receipt.hash !== hash) return fail(409);
        await db.query('COMMIT');

        return receipt.response;
      }

      const before = (
        await db.query('SELECT * FROM group_effective_policy($1,$2)', [
          scope.type === 'region' ? scope.id : null,
          scope.type === 'organization' ? scope.id : null,
        ])
      ).rows[0];

      if ('v' + before.revision !== body.expectedVersion) return fail(conditional ? 412 : 409);
      let next = values;

      if (rollback) {
        const old = (
          await db.query(
            'SELECT after_values FROM group_scoped_history WHERE scope=$1 AND revision=$2',
            [keyOf(scope), body.version!.slice(1)],
          )
        ).rows[0];

        if (!old) return fail(404);
        next = valuesOf(old.after_values.values, true);
      }

      const revision = (await db.query("SELECT nextval('group_policy_revision_seq') AS revision"))
        .rows[0].revision;

      const previous = { scope, version: 'v' + before.revision, values: before.settings };
      const response = { scope, version: 'v' + revision, values: next! };

      const saved = await db.query(
        'INSERT INTO group_scoped_policy(scope,revision,settings) VALUES($1,$2,$3) ON CONFLICT(scope) DO UPDATE SET revision=excluded.revision,settings=excluded.settings RETURNING id',
        [keyOf(scope), revision, next],
      );

      await db.query(
        'INSERT INTO group_scoped_history(scope,revision,actor_id,reason,before_values,after_values) VALUES($1,$2,$3,$4,$5,$6)',
        [keyOf(scope), revision, actor, body.reason, previous, response],
      );

      await db.query('INSERT INTO group_policy_receipts VALUES($1,$2,$3,$4)', [
        actor,
        key,
        hash,
        response,
      ]);

      const id = randomUUID();

      // The outbox row commits with the change, so the event cannot be lost or sent for a rollback.
      await db.query('INSERT INTO group_event_outbox(id,payload) VALUES($1,$2)', [
        id,
        {
          id,
          type: 'policy.changed',
          version: 1,
          source: 'groups',
          occurredAt: new Date().toISOString(),
          subject: saved.rows[0].id,
          requestId: request.id,
          data: { policyId: saved.rows[0].id, scope, revision: Number(revision) },
        },
      ]);

      await db.query('COMMIT');

      return response;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally {
      db.release();
    }
  }

  app.put(path, request => update(request, false));
  app.post(path + '/rollback', request => update(request, true));

  // Newest first, 100 per page; one extra row is fetched to know if another page exists.
  app.get(path + '/history', async request => {
    const scope = queryScope(request);

    authorize(request, scope);
    const before = (request.query as Record<string, string>).before;
    if (before && !/^[1-9][0-9]{0,8}$/.test(before)) return fail(400);

    const rows = (
      await getPool().query(
        `SELECT id,revision AS version,actor_id AS "actorId",reason,
      before_values AS before,after_values AS after,created_at AS "createdAt" FROM group_scoped_history
      WHERE scope=$1 AND ($2::bigint IS NULL OR revision<$2) ORDER BY revision DESC LIMIT 101`,
        [keyOf(scope), before ?? null],
      )
    ).rows;

    return {
      items: rows.slice(0, 100).map(row => ({ ...row, version: Number(row.version) })),
      ...(rows.length > 100 ? { nextCursor: String(rows[99].version) } : {}),
    };
  });
}
