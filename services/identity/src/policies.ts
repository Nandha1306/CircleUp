import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { uuid } from '../../../packages/member-auth/server.js';
import { IdentityError } from './registration/errors.js';
import { validateRegistrationAgePolicy } from './registration-age-policy.js';

/** What a registration policy applies to: everyone, one region, or one organization. */
export type Scope = { type: 'global' } | { type: 'region' | 'organization'; id: string };

/** The youngest and oldest age allowed to register. */
export type Values = { registrationAgeMin: number; registrationAgeMax: number };

/** A policy as returned to admins, with its version for safe updates. */
export type View = { scope: Scope; version: string; values: Values };

/** A requested change; expectedVersion stops two admins overwriting each other. */
export type Update = { scope: Scope; expectedVersion: string; values: Values; reason: string };

/** Reject bad admin input with a 400. */
function invalid(): never {
  throw new IdentityError(400, 'INVALID_POLICY_INPUT', 'Invalid policy input');
}

/** Validate a scope sent by a client and normalise its id. */
export function parseScope(value: unknown): Scope {
  if (!value || typeof value !== 'object') return invalid();
  const scope = value as Record<string, unknown>;
  if (scope.type === 'global' && Object.keys(scope).length === 1) return { type: 'global' };
  if (Object.keys(scope).length !== 2 || typeof scope.id !== 'string') return invalid();

  if (scope.type === 'region' && /^[A-Z]{2}$/.test(scope.id)) {
    return { type: 'region', id: scope.id };
  }

  if (scope.type === 'organization' && uuid.test(scope.id)) {
    return { type: 'organization', id: scope.id.toLowerCase() };
  }

  return invalid();
}

/** Validate a whole update body before it reaches the database. */
export function parseUpdate(value: unknown): Update {
  if (!value || typeof value !== 'object') return invalid();
  const input = value as Update;

  if (
    Object.keys(input).length !== 4 ||
    typeof input.expectedVersion !== 'string' ||
    !/^v(0|[1-9][0-9]{0,8})$/.test(input.expectedVersion) ||
    typeof input.reason !== 'string' ||
    !input.reason.trim() ||
    input.reason.length > 400 ||
    !input.values ||
    typeof input.values !== 'object' ||
    Object.keys(input.values).length !== 2
  ) {
    return invalid();
  }

  try {
    validateRegistrationAgePolicy(input.values);
  } catch {
    return invalid();
  }

  if (input.values.registrationAgeMax > 2147483647) return invalid();

  return {
    scope: parseScope(input.scope),
    expectedVersion: input.expectedVersion,
    values: {
      registrationAgeMin: input.values.registrationAgeMin,
      registrationAgeMax: input.values.registrationAgeMax,
    },
    reason: input.reason.trim(),
  };
}

/** The global scope has no id, so it is stored as an empty string. */
const scopeId = (scope: Scope) => scope.type === 'global' ? '' : scope.id;

/** Pick the most specific policy that exists: organization, then region, then global. */
export async function resolvePolicy(client: PoolClient, region?: string, organization?: string) {
  const result = await client.query<{ age_min: number; age_max: number; version: number }>(
    `SELECT age_min,age_max,version FROM identity.policies
     WHERE scope_type='global' OR (scope_type='region' AND scope_id=$1)
       OR (scope_type='organization' AND scope_id=$2)
     ORDER BY CASE scope_type WHEN 'global' THEN 0 WHEN 'region' THEN 1 ELSE 2 END`,
    [region ?? null, organization ?? null],
  );

  // Rows are ordered from broadest to narrowest, so the last one wins.
  const row = result.rows.at(-1);
  if (!row) throw new Error('Identity policy missing');

  return { ageMin: row.age_min, ageMax: row.age_max, version: row.version };
}

/** Stores versioned registration age policies with history, receipts and events. */
export class IdentityPolicies {
  constructor(private readonly pool: Pool) {}

  /** Run database work in one transaction, committing on success and rolling back on error. */
  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      // The same lock protects inherited reads and writes across all scopes.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('identity:policies',0))");
      const result = await work(client);

      await client.query('COMMIT');

      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /** The effective values for a scope and the version an update must quote. */
  private async view(client: PoolClient, scope: Scope): Promise<View> {
    const row = (
      await client.query(
        'SELECT version FROM identity.policies WHERE scope_type=$1 AND scope_id=$2',
        [scope.type, scopeId(scope)],
      )
    ).rows[0];

    const effective = await resolvePolicy(
      client,
      scope.type === 'region' ? scope.id : undefined,
      scope.type === 'organization' ? scope.id : undefined,
    );

    return {
      scope,
      version: `v${row?.version ?? effective.version}`,
      values: {
        registrationAgeMin: effective.ageMin,
        registrationAgeMax: effective.ageMax,
      },
    };
  }

  /** Read one scope's policy. */
  read(scope: Scope): Promise<View> {
    return this.transaction(client => this.view(client, scope));
  }

  /** Resolve the limits that apply to a person's region and organization. */
  resolve(region?: string, organization?: string) {
    return this.transaction(client => resolvePolicy(client, region, organization));
  }

  /** Change a policy once per idempotency key, recording history and an outbox event. */
  update(
    actor: string,
    key: string,
    input: Update,
    requestId: string,
    rollbackVersion?: string,
    conditional = false,
  ): Promise<View> {
    const hash = createHash('sha256')
      .update(JSON.stringify([input, rollbackVersion ?? null]))
      .digest('hex');

    return this.transaction(async client => {
      const receipt = (
        await client.query(
          'SELECT request_hash,response FROM identity.policy_receipts WHERE actor_id=$1 AND key=$2',
          [actor, key],
        )
      ).rows[0];

      // A retry of a finished request gets the same answer and changes nothing.
      if (receipt) {
        if (receipt.request_hash !== hash) {
          throw new IdentityError(409, 'IDEMPOTENCY_MISMATCH', 'Key already used');
        }

        return receipt.response as View;
      }

      const before = await this.view(client, input.scope);

      if (before.version !== input.expectedVersion) {
        throw new IdentityError(conditional ? 412 : 409, 'VERSION_CONFLICT', 'Reload policy');
      }

      const row = (
        await client.query(
          `INSERT INTO identity.policies(scope_type,scope_id,version,age_min,age_max)
        VALUES ($1,$2,$5,$3,$4) ON CONFLICT(scope_type,scope_id) DO UPDATE SET
        version=identity.policies.version+1,age_min=EXCLUDED.age_min,age_max=EXCLUDED.age_max RETURNING id,version`,
          [
            input.scope.type,
            scopeId(input.scope),
            input.values.registrationAgeMin,
            input.values.registrationAgeMax,
            Number(before.version.slice(1)) + 1,
          ],
        )
      ).rows[0];

      const after: View = { scope: input.scope, version: `v${row.version}`, values: input.values };

      await client.query(
        `INSERT INTO identity.policy_history
        (id,scope_type,scope_id,version,actor_id,request_id,reason,before_values,after_values)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          randomUUID(),
          input.scope.type,
          scopeId(input.scope),
          row.version,
          actor,
          requestId,
          input.reason,
          before,
          after,
        ],
      );

      const id = randomUUID();

      await client.query('INSERT INTO identity.policy_outbox(id,payload) VALUES ($1,$2)', [
        id,
        {
          id,
          type: 'policy.changed',
          version: 1,
          source: 'identity',
          occurredAt: new Date().toISOString(),
          subject: row.id,
          requestId,
          data: { policyId: row.id, revision: row.version, scope: input.scope },
        },
      ]);

      await client.query('INSERT INTO identity.policy_receipts VALUES ($1,$2,$3,$4)', [
        actor,
        key,
        hash,
        after,
      ]);

      return after;
    });
  }

  /** Past versions of a scope, newest first; 101 rows reveal whether another page exists. */
  history(scope: Scope, before?: number) {
    return this.transaction(
      async client =>
        (
          await client.query(
            `SELECT id,version,actor_id AS "actorId",reason,before_values AS "before",after_values AS "after",
       created_at AS "createdAt" FROM identity.policy_history WHERE scope_type=$1 AND scope_id=$2
       AND ($3::integer IS NULL OR version<$3) ORDER BY version DESC LIMIT 101`,
            [scope.type, scopeId(scope), before ?? null],
          )
        ).rows,
    );
  }

  /** Restore an old version by saving its values as a new version, so history is never rewritten. */
  async rollback(
    actor: string,
    key: string,
    scope: Scope,
    version: string,
    expectedVersion: string,
    reason: string,
    requestId: string,
    conditional = false,
  ) {
    const result = await this.pool.query(
      'SELECT after_values FROM identity.policy_history WHERE scope_type=$1 AND scope_id=$2 AND version=$3',
      [scope.type, scopeId(scope), version],
    );

    if (!result.rowCount) {
      throw new IdentityError(404, 'POLICY_VERSION_NOT_FOUND', 'Policy version not found');
    }

    return this.update(
      actor,
      key,
      parseUpdate({ scope, expectedVersion, reason, values: result.rows[0].after_values.values }),
      requestId,
      version,
      conditional,
    );
  }
}
