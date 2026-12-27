import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { requirePolicyAdmin } from '../../../packages/member-auth/requests.js';
import { policyMatch, policyRead } from '../../../packages/server/policy-http.js';

/** What a setting applies to: everyone, one region, or one organization. */
type Scope = { type: 'global' } | { type: 'region' | 'organization'; id: string };

/** The setting as admins see it, with its version for safe saving. */
type View = { scope: Scope; version: string; values: { enabled: boolean } };

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** Validate a scope and return it with its row name. */
function parseScope(value: unknown): { scope: Scope; name: string } {
  const { type, id, ...rest } = (value ?? {}) as Record<string, unknown>;

  if (Object.keys(rest).length) throw Error('invalid_input');
  if (type === 'global' && id === undefined) return { scope: { type }, name: 'global' };

  if (type === 'region' && typeof id === 'string' && /^[A-Z]{2}$/.test(id)) {
    return { scope: { type, id }, name: 'region:' + id };
  }

  if (type === 'organization' && typeof id === 'string' && uuid.test(id)) {
    return { scope: { type, id: id.toLowerCase() }, name: 'organization:' + id.toLowerCase() };
  }

  throw Error('invalid_input');
}

/** Read one scope, falling back to the global value while it has no row of its own. */
async function read(db: Pool | PoolClient, scope: Scope, name: string): Promise<View> {
  const { rows } = await db.query<{ enabled: boolean; revision: number }>(
    `SELECT (settings->>'enabled')::boolean AS enabled,revision FROM events_policy
     WHERE scope IN ('global',$1) ORDER BY scope='global' LIMIT 1`,
    [name],
  );

  if (!rows[0]) throw Error('policy_unavailable');

  return { scope, version: 'v' + rows[0].revision, values: { enabled: rows[0].enabled } };
}

/** Is creating and announcing events on here? The most specific scope wins. */
export async function eventsEnabled(
  db: PoolClient,
  region: string,
  organizationId?: string,
): Promise<boolean> {
  const { rows } = await db.query<{ enabled: boolean }>(
    `SELECT (settings->>'enabled')::boolean AS enabled FROM events_policy
     WHERE scope IN ('global',$1,$2)
     ORDER BY CASE scope WHEN 'global' THEN 0 WHEN $1 THEN 1 ELSE 2 END DESC LIMIT 1`,
    [`region:${region}`, organizationId ? `organization:${organizationId.toLowerCase()}` : null],
  );

  return rows[0]?.enabled === true;
}

/** Save one change with its audit row; a retry returns the first answer. */
async function update(pool: Pool, actorId: string, key: string, body: unknown): Promise<View> {
  const { scope: rawScope, expectedVersion, values, reason, ...rest } = (body ?? {}) as Record<string, unknown>;
  const { scope, name } = parseScope(rawScope);
  const enabled = (values as { enabled?: unknown } | undefined)?.enabled;
  const text = typeof reason === 'string' ? reason.trim() : '';

  if (
    Object.keys(rest).length ||
    typeof enabled !== 'boolean' ||
    Object.keys(values as object).length !== 1 ||
    typeof expectedVersion !== 'string' ||
    !text ||
    text.length > 400
  ) {
    throw Error('invalid_input');
  }

  const hash = createHash('sha256')
    .update(JSON.stringify([name, expectedVersion, enabled, text]))
    .digest('hex');
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    // One change at a time, so versions never repeat.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('events:policy',0))");

    const prior = await client.query<{ request_hash: string; response: View }>(
      'SELECT request_hash,response FROM events_policy_receipts WHERE actor_id=$1 AND idempotency_key=$2',
      [actorId, key],
    );

    if (prior.rows[0]) {
      if (prior.rows[0].request_hash !== hash) throw Error('idempotency_conflict');
      await client.query('COMMIT');

      return prior.rows[0].response;
    }

    const before = await read(client, scope, name);
    if (before.version !== expectedVersion) throw Error('version_conflict');

    const {
      rows: [{ revision }],
    } = await client.query<{ revision: number }>(
      `INSERT INTO events_policy(scope,revision,settings)
       VALUES ($1,(SELECT max(revision)+1 FROM events_policy),jsonb_build_object('enabled',$2::boolean))
       ON CONFLICT (scope) DO UPDATE SET revision=EXCLUDED.revision,settings=EXCLUDED.settings
       RETURNING revision`,
      [name, enabled],
    );
    const view: View = { scope, version: 'v' + revision, values: { enabled } };

    await client.query(
      `INSERT INTO events_policy_audit(scope,revision,actor_id,reason,before_enabled,after_enabled)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [name, revision, actorId, text, before.values.enabled, enabled],
    );
    await client.query(
      'INSERT INTO events_policy_receipts(actor_id,idempotency_key,request_hash,response) VALUES ($1,$2,$3,$4)',
      [actorId, key, hash, view],
    );
    await client.query('COMMIT');

    return view;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Admin routes that read and change the events switch. */
export function registerPolicies(app: FastifyInstance, pool: Pool): void {
  const path = '/v1/admin/policies/events';

  app.get(path, async (request, reply) => {
    const { scopeType, scopeId, ...rest } = request.query as Record<string, unknown>;
    if (Object.keys(rest).length) throw Error('invalid_input');

    const { scope, name } = parseScope({ type: scopeType, ...(scopeId === undefined ? {} : { id: scopeId }) });
    requirePolicyAdmin(request, 'events', scope);

    return policyRead(request, reply, await read(pool, scope, name));
  });

  app.put(path, async request => {
    const body = request.body as { scope?: unknown; expectedVersion?: unknown } | undefined;
    const actor = requirePolicyAdmin(request, 'events', parseScope(body?.scope).scope);
    const key = request.headers['idempotency-key'];

    if (typeof key !== 'string' || key.length < 16 || key.length > 512) throw Error('invalid_input');

    try {
      policyMatch(request, String(body?.expectedVersion));
    } catch {
      throw Error('version_conflict');
    }

    return update(pool, actor.userId.toLowerCase(), key, request.body);
  });
}
