import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { ExpenseError } from './errors.js';

/** What a policy applies to: everyone, one region, or one organization. */
export type Scope = { type: 'global' } | { type: 'region' | 'organization'; id: string };

/** The group's region and organization, taken from Groups. */
export type PolicyContext = { region?: string; organizationId?: string };

/** A policy as returned to admins, with its version for safe updates. */
export type View = { scope: Scope; version: string; values: { enabled: boolean } };

/** A requested change to the expenses on/off switch. */
export type PolicyUpdate = {
  scope: Scope;
  expectedVersion: string;
  values: { enabled: boolean };
  reason: string;
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Reject bad policy input with a 400. */
function invalid(): never {
  throw new ExpenseError(400, 'INVALID_POLICY_INPUT');
}

/** True for a plain JSON object. */
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Validate a scope sent by a client and normalise its id. */
export function parseScope(value: unknown): Scope {
  if (!record(value)) return invalid();
  if (value.type === 'global' && Object.keys(value).length === 1) return { type: 'global' };
  if (Object.keys(value).length !== 2 || typeof value.id !== 'string') return invalid();

  if (value.type === 'region' && value.id.length === 2 && /^[A-Z]{2}$/.test(value.id)) {
    return { type: 'region', id: value.id };
  }

  if (value.type === 'organization' && value.id.length === 36 && uuidPattern.test(value.id)) {
    return { type: 'organization', id: value.id.toLowerCase() };
  }

  return invalid();
}

/** Validate a whole update body before it reaches the database. */
export function parseUpdate(value: unknown): PolicyUpdate {
  if (
    !record(value) ||
    Object.keys(value).length !== 4 ||
    typeof value.expectedVersion !== 'string' ||
    !/^v[1-9][0-9]{0,9}$/.test(value.expectedVersion) ||
    String(Number(value.expectedVersion.slice(1))) !== value.expectedVersion.slice(1) ||
    Number(value.expectedVersion.slice(1)) > 2147483647 ||
    typeof value.reason !== 'string' ||
    value.reason.length > 400 ||
    !value.reason.trim() ||
    !record(value.values) ||
    Object.keys(value.values).length !== 1 ||
    typeof value.values.enabled !== 'boolean'
  ) {
    return invalid();
  }

  return {
    scope: parseScope(value.scope),
    expectedVersion: value.expectedVersion,
    values: { enabled: value.values.enabled },
    reason: value.reason.trim(),
  };
}

/** A stored policy row. */
type PolicyRow = { id: string; enabled: boolean; revision: number };

/** Turn a scope into the context used to look up its effective value. */
function contextFor(scope: Scope): PolicyContext {
  if (scope.type === 'region') return { region: scope.id };
  if (scope.type === 'organization') return { organizationId: scope.id };

  return {};
}

// The global row is the lock shared by every policy reader and writer.
async function globalPolicy(client: PoolClient, edit = false): Promise<PolicyRow> {
  const {
    rows: [row],
  } = await client.query<PolicyRow>(
    'SELECT id,enabled,revision FROM expense_policy WHERE singleton FOR ' +
      (edit ? 'UPDATE' : 'SHARE'),
  );

  if (!row) throw new ExpenseError(503, 'EXPENSE_POLICY_UNAVAILABLE');

  return row;
}

/** Apply overrides on top of the global value; organization wins over region. */
async function effective(client: PoolClient, global: PolicyRow, context: PolicyContext) {
  const { rows } = await client.query<PolicyRow & { scope_type: string }>(
    `SELECT id,enabled,revision,scope_type FROM expense_policy_overrides
      WHERE (scope_type='region' AND scope_id=$1)
         OR (scope_type='organization' AND scope_id=$2)
      ORDER BY CASE scope_type WHEN 'region' THEN 0 ELSE 1 END`,
    [context.region ?? null, context.organizationId ?? null],
  );

  let enabled = global.enabled;
  let revision = global.revision;

  for (const row of rows) {
    enabled = row.enabled;
    revision = Math.max(revision, row.revision);
  }

  return { enabled, version: 'v' + revision };
}

// Call with the member transaction's client so the shared lock lasts until commit.
// Context must come from the trusted Groups response.
export async function resolvePolicy(client: PoolClient, context: PolicyContext = {}) {
  const global = await globalPolicy(client);

  return effective(client, global, context);
}

/** The effective value and version for one scope. */
async function view(client: PoolClient, global: PolicyRow, scope: Scope): Promise<View> {
  const { enabled, version } = await effective(client, global, contextFor(scope));

  return { scope, version, values: { enabled } };
}

/** Read one scope's policy in a transaction. */
export async function readPolicy(pool: Pool, scope: Scope): Promise<View> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const global = await globalPolicy(client);
    const result = await view(client, global, scope);

    await client.query('COMMIT');

    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Change a policy once per idempotency key, with an audit row and an outbox event. */
export async function updatePolicy(
  pool: Pool,
  args: {
    actorId: string;
    key: string;
    input: PolicyUpdate;
    requestId: string;
    conditional?: boolean;
  },
): Promise<View> {
  const { actorId, key, requestId, conditional = false } = args;
  const input = parseUpdate(args.input);

  if (typeof key !== 'string' || key.length < 16 || key.length > 512) return invalid();
  const scopeId = input.scope.type === 'global' ? null : input.scope.id;

  const hash = createHash('sha256')
    .update(
      JSON.stringify([
        input.scope.type,
        scopeId,
        input.expectedVersion,
        input.values.enabled,
        input.reason,
      ]),
    )
    .digest('hex');

  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const global = await globalPolicy(client, true);

    const {
      rows: [receipt],
    } = await client.query<{ request_hash: string; response: View }>(
      'SELECT request_hash,response FROM expense_policy_receipts WHERE actor_id=$1 AND idempotency_key=$2',
      [actorId, key],
    );

    if (receipt) {
      if (receipt.request_hash !== hash) throw new ExpenseError(409, 'IDEMPOTENCY_CONFLICT');
      await client.query('COMMIT');

      return receipt.response;
    }

    const before = await view(client, global, input.scope);

    if (before.version !== input.expectedVersion) {
      throw new ExpenseError(conditional ? 412 : 409, 'VERSION_CONFLICT');
    }

    const {
      rows: [next],
    } = await client.query<{ revision: number }>(
      "SELECT nextval('expense_policy_revision_seq')::integer AS revision",
    );

    let policyId: string;

    if (input.scope.type === 'global') {
      policyId = global.id;

      await client.query('UPDATE expense_policy SET enabled=$1,revision=$2 WHERE singleton', [
        input.values.enabled,
        next.revision,
      ]);
    } else {
      const {
        rows: [row],
      } = await client.query<{ id: string }>(
        `INSERT INTO expense_policy_overrides(scope_type,scope_id,enabled,revision)
          VALUES ($1,$2,$3,$4)
          ON CONFLICT (scope_type,scope_id) DO UPDATE SET
            enabled=EXCLUDED.enabled,revision=EXCLUDED.revision RETURNING id`,
        [input.scope.type, scopeId, input.values.enabled, next.revision],
      );

      policyId = row.id;
    }

    const result: View = { scope: input.scope, version: 'v' + next.revision, values: input.values };

    await client.query(
      `INSERT INTO expense_policy_audit
        (id,policy_id,revision,actor_id,request_id,reason,before_values,after_values)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [randomUUID(), policyId, next.revision, actorId, requestId, input.reason, before, result],
    );

    const eventId = randomUUID();

    const event = {
      id: eventId,
      type: 'policy.changed',
      version: 1,
      source: 'expenses',
      occurredAt: new Date().toISOString(),
      subject: policyId,
      requestId,
      data: { policyId, revision: next.revision, scope: input.scope },
    };

    await client.query('INSERT INTO expense_event_outbox(id,payload) VALUES ($1,$2)', [
      eventId,
      event,
    ]);

    await client.query(
      'INSERT INTO expense_policy_receipts(actor_id,idempotency_key,request_hash,response) VALUES ($1,$2,$3,$4)',
      [actorId, key, hash, result],
    );

    await client.query('COMMIT');

    return result;
  } catch (error) {
    await client.query('ROLLBACK');

    // 2200H: the revision sequence has no numbers left.
    if ((error as { code?: string }).code === '2200H') {
      throw new ExpenseError(503, 'POLICY_VERSION_EXHAUSTED');
    }

    throw error;
  } finally {
    client.release();
  }
}
