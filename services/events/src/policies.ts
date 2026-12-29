import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { requirePolicyAdmin } from '../../../packages/member-auth/requests.js';
import { policyMatch, policyRead } from '../../../packages/server/policy-http.js';

/** What a setting applies to: everyone, one region, or one organization. */
type Scope = { type: 'global' } | { type: 'region' | 'organization'; id: string };

/** The setting as admins see it, with its version for safe saving. */
type View = { scope: Scope; version: string; values: { enabled: boolean } };

/** One recorded change, as the policy editor reads it. */
type HistoryEntry = {
  id: string;
  version: number;
  actorId: string;
  reason: string;
  before: View;
  after: View;
  createdAt: Date;
};

const historyPage = 100;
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
  db: Pool | PoolClient,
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

/** List one scope's recorded changes, newest first, optionally only those older than a version. */
async function readHistory(pool: Pool, scope: Scope, name: string, before?: number) {
  // The table keeps the old value but not the old version. That version is the scope's previous
  // change or, before the scope had its own row, the global one. v1 is the value from migration 003.
  const { rows } = await pool.query<{
    id: string;
    revision: number;
    actor_id: string;
    reason: string;
    before_enabled: boolean;
    after_enabled: boolean;
    created_at: Date;
    before_revision: number;
  }>(
    `SELECT id,revision,actor_id,reason,before_enabled,after_enabled,created_at,
       COALESCE(
         (SELECT max(own.revision) FROM events_policy_audit own
           WHERE own.scope=change.scope AND own.revision<change.revision),
         (SELECT max(wide.revision) FROM events_policy_audit wide
           WHERE wide.scope='global' AND wide.revision<change.revision),
         1
       ) AS before_revision
     FROM events_policy_audit change
     WHERE scope=$1 AND ($2::integer IS NULL OR revision<$2)
     ORDER BY revision DESC LIMIT $3`,
    [name, before ?? null, historyPage + 1],
  );

  const items = rows.slice(0, historyPage).map((row): HistoryEntry => ({
    id: row.id,
    version: row.revision,
    actorId: row.actor_id,
    reason: row.reason,
    before: { scope, version: 'v' + row.before_revision, values: { enabled: row.before_enabled } },
    after: { scope, version: 'v' + row.revision, values: { enabled: row.after_enabled } },
    createdAt: row.created_at,
  }));

  // The extra row is never returned; it only proves that an older page exists.
  return {
    items,
    ...(rows.length > historyPage ? { nextCursor: String(items[historyPage - 1].version) } : {}),
  };
}

/** The value one of this scope's earlier versions had. */
async function enabledAt(client: PoolClient, name: string, version: string): Promise<boolean> {
  const { rows } = await client.query<{ after_enabled: boolean }>(
    'SELECT after_enabled FROM events_policy_audit WHERE scope=$1 AND revision=$2',
    [name, Number(version.slice(1))],
  );

  if (!rows[0]) throw Error('policy_version_not_found');

  return rows[0].after_enabled;
}

/** What to save: a new value, or the value an earlier version had. */
type Change = { enabled: boolean } | { restore: string };

/** Read the new value from a save, or the version from a restore. */
function parseChange(input: Record<string, unknown>, rollback: boolean): Change {
  if (rollback) {
    const { version, ...rest } = input;

    if (Object.keys(rest).length || typeof version !== 'string' || !/^v[1-9][0-9]{0,8}$/.test(version)) {
      throw Error('invalid_input');
    }

    return { restore: version };
  }

  const { values, ...rest } = input;
  const enabled = (values as { enabled?: unknown } | undefined)?.enabled;

  if (
    Object.keys(rest).length ||
    typeof enabled !== 'boolean' ||
    Object.keys(values as object).length !== 1
  ) {
    throw Error('invalid_input');
  }

  return { enabled };
}

/** Save or restore as a new version with its audit row; a retry returns the first answer. */
async function update(
  pool: Pool,
  actorId: string,
  key: string,
  body: unknown,
  rollback: boolean,
  /** The error for a version that is no longer current. */
  stale: string,
): Promise<View> {
  const { scope: rawScope, expectedVersion, reason, ...input } = (body ?? {}) as Record<string, unknown>;
  const { scope, name } = parseScope(rawScope);
  const change = parseChange(input, rollback);
  const text = typeof reason === 'string' ? reason.trim() : '';

  if (typeof expectedVersion !== 'string' || !text || text.length > 400) {
    throw Error('invalid_input');
  }

  // A restore puts its version where a save has true/false, so one key cannot serve both.
  const hash = createHash('sha256')
    .update(JSON.stringify([name, expectedVersion, 'restore' in change ? change : change.enabled, text]))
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
    if (before.version !== expectedVersion) throw Error(stale);

    const enabled =
      'restore' in change ? await enabledAt(client, name, change.restore) : change.enabled;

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

/** Read the scope from a query string. */
function queryScope(query: Record<string, unknown>) {
  const { scopeType, scopeId, ...rest } = query;
  if (Object.keys(rest).length) throw Error('invalid_input');

  return parseScope({ type: scopeType, ...(scopeId === undefined ? {} : { id: scopeId }) });
}

/** Admin routes that read, change, list and restore the events switch. */
export function registerPolicies(app: FastifyInstance, pool: Pool): void {
  const path = '/v1/admin/policies/events';

  app.get(path, async (request, reply) => {
    const { scope, name } = queryScope(request.query as Record<string, unknown>);
    requirePolicyAdmin(request, 'events', scope);

    return policyRead(request, reply, await read(pool, scope, name));
  });

  app.get(path + '/history', async request => {
    const { before, ...query } = request.query as Record<string, unknown>;
    const { scope, name } = queryScope(query);
    requirePolicyAdmin(request, 'events', scope);

    if (before !== undefined && (typeof before !== 'string' || !/^[1-9][0-9]{0,8}$/.test(before))) {
      throw Error('invalid_cursor');
    }

    return readHistory(pool, scope, name, before === undefined ? undefined : Number(before));
  });

  /** Check the admin, retry key and version header, then save or restore. */
  async function save(request: FastifyRequest, rollback: boolean) {
    const body = request.body as { scope?: unknown; expectedVersion?: unknown } | undefined;
    const actor = requirePolicyAdmin(request, 'events', parseScope(body?.scope).scope);
    const key = request.headers['idempotency-key'];

    if (typeof key !== 'string' || key.length < 16 || key.length > 512) throw Error('invalid_input');

    // Restore answers a stale If-Match with 412 like the other services. Save has always used 409 here.
    const conditional = rollback && request.headers['if-match'] !== undefined;
    const stale = conditional ? 'precondition_failed' : 'version_conflict';

    try {
      policyMatch(request, String(body?.expectedVersion));
    } catch {
      throw Error(stale);
    }

    return update(pool, actor.userId.toLowerCase(), key, request.body, rollback, stale);
  }

  app.put(path, request => save(request, false));
  app.post(path + '/rollback', request => save(request, true));
}
