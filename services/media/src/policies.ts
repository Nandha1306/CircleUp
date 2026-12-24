import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { MediaError } from './errors.js';
import { lockPolicies, transaction } from './transaction.js';

export type Scope = { type: 'global' } | { type: 'region' | 'organization'; id: string };
export interface PolicyContext {
  region: string;
  organizationId?: string;
}
export interface MediaPolicy {
  enabled: boolean;
  imageMaxBytes: number;
  groupStorageMaxBytes: number;
}
export interface PolicyView {
  scope: Scope;
  version: string;
  values: MediaPolicy;
}
export interface PolicyUpdate {
  scope: Scope;
  expectedVersion: string;
  values: MediaPolicy;
  reason: string;
}
export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function invalid(message: string): never {
  throw new MediaError(400, 'INVALID_POLICY_INPUT', message);
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Match the OpenAPI Scope union, including rejection of extra properties.
export function parseScope(value: unknown): Scope {
  if (!record(value)) return invalid('Provide a policy scope');
  if (value.type === 'global' && Object.keys(value).length === 1) return { type: 'global' };
  if (Object.keys(value).length !== 2 || typeof value.id !== 'string')
    return invalid('Invalid policy scope');
  if (value.type === 'region' && /^[A-Z]{2}$/.test(value.id))
    return { type: 'region', id: value.id };
  if (value.type === 'organization' && uuidPattern.test(value.id))
    return { type: 'organization', id: value.id.toLowerCase() };
  return invalid('Invalid policy scope');
}

// PUT replaces all three keys at the selected scope; partial stored overrides
// still resolve per key for future migration and administrative tooling.
export function parseUpdate(value: unknown): PolicyUpdate {
  if (
    !record(value) ||
    Object.keys(value).length !== 4 ||
    typeof value.expectedVersion !== 'string' ||
    !/^v(0|[1-9][0-9]{0,8})$/.test(value.expectedVersion) ||
    typeof value.reason !== 'string' ||
    !value.reason.trim() ||
    value.reason.length > 400 ||
    !record(value.values) ||
    Object.keys(value.values).length !== 3
  )
    return invalid('Provide scope, expectedVersion, all policy values and reason');
  const { enabled, imageMaxBytes, groupStorageMaxBytes } = value.values;
  if (
    typeof enabled !== 'boolean' ||
    !Number.isSafeInteger(imageMaxBytes) ||
    Number(imageMaxBytes) <= 0 ||
    !Number.isSafeInteger(groupStorageMaxBytes) ||
    Number(groupStorageMaxBytes) <= 0
  )
    return invalid('Policy limits must be positive safe integers');
  return {
    scope: parseScope(value.scope),
    expectedVersion: value.expectedVersion,
    reason: value.reason,
    values: {
      enabled,
      imageMaxBytes: Number(imageMaxBytes),
      groupStorageMaxBytes: Number(groupStorageMaxBytes),
    },
  };
}

const scopeId = (scope: Scope) => (scope.type === 'global' ? '' : scope.id);

/** Stores media limits for everyone, a region or an organization. */
export class PolicyStore {
  constructor(readonly pool: Pool) {}

  // Call inside a transaction holding lockPolicies. Context comes from the
  // trusted Groups adapter, never from client-controlled region headers.
  async effective(client: PoolClient, context: Partial<PolicyContext>): Promise<MediaPolicy> {
    const result = await client.query(
      `SELECT enabled, image_max_bytes, group_storage_max_bytes
      FROM media.policies WHERE scope_type = 'global'
      OR (scope_type = 'region' AND scope_id = $1)
      OR (scope_type = 'organization' AND scope_id = $2)
      ORDER BY CASE scope_type WHEN 'global' THEN 0 WHEN 'region' THEN 1 ELSE 2 END`,
      [context.region ?? null, context.organizationId ?? null],
    );

    const values: Partial<MediaPolicy> = {};

    for (const row of result.rows) {
      if (row.enabled !== null) values.enabled = row.enabled;
      if (row.image_max_bytes !== null) values.imageMaxBytes = Number(row.image_max_bytes);
      if (row.group_storage_max_bytes !== null)
        values.groupStorageMaxBytes = Number(row.group_storage_max_bytes);
    }

    if (
      typeof values.enabled !== 'boolean' ||
      !Number.isSafeInteger(values.imageMaxBytes) ||
      !Number.isSafeInteger(values.groupStorageMaxBytes)
    ) {
      throw new MediaError(503, 'INVALID_POLICY', 'Media policy is unavailable');
    }

    return values as MediaPolicy;
  }

  // Missing overrides inherit the current global version. Organization-to-region
  // mapping is unavailable to this admin endpoint, so no region is guessed.
  async read(scope: Scope): Promise<PolicyView> {
    return transaction(this.pool, async client => {
      await lockPolicies(client);
      return this.view(client, scope);
    });
  }

  /** Return the limits that apply to one scope, with their version. */
  private async view(client: PoolClient, scope: Scope): Promise<PolicyView> {
    const context =
      scope.type === 'region'
        ? { region: scope.id }
        : scope.type === 'organization'
          ? { organizationId: scope.id }
          : {};

    const row = await client.query(
      `SELECT max(revision) AS revision FROM media.policies WHERE scope_type='global'
      OR (scope_type='region' AND scope_id=$1) OR (scope_type='organization' AND scope_id=$2)`,
      [context.region ?? null, context.organizationId ?? null],
    );

    return {
      scope,
      version: 'v' + row.rows[0].revision,
      values: await this.effective(client, context),
    };
  }

  /** List earlier limits, newest first. */
  async history(scope: Scope, before?: number) {
    const result = await this.pool.query(
      `SELECT a.id,a.revision AS version,a.actor_id AS "actorId",a.reason,
      a.before_values AS before,a.after_values AS after,a.created_at AS "createdAt"
      FROM media.policy_audit a JOIN media.policies p ON p.id=a.policy_id
      WHERE p.scope_type=$1 AND p.scope_id=$2 AND ($3::integer IS NULL OR a.revision<$3)
      ORDER BY a.revision DESC LIMIT 101`,
      [scope.type, scopeId(scope), before ?? null],
    );

    const rows = result.rows;
    return {
      items: rows.slice(0, 100),
      ...(rows.length > 100 ? { nextCursor: String(rows[99].version) } : {}),
    };
  }

  /** Restore earlier limits by saving them as a new version. */
  async rollback(
    actor: string,
    key: string,
    scope: Scope,
    version: number,
    expectedVersion: string,
    reason: string,
    requestId: string,
    conditional = false,
  ) {
    const result = await this.pool.query(
      `SELECT a.after_values FROM media.policy_audit a
      JOIN media.policies p ON p.id=a.policy_id WHERE p.scope_type=$1 AND p.scope_id=$2 AND a.revision=$3`,
      [scope.type, scopeId(scope), version],
    );

    if (!result.rowCount)
      throw new MediaError(404, 'POLICY_VERSION_NOT_FOUND', 'Policy version not found');
    return this.update(
      actor,
      key,
      parseUpdate({ scope, expectedVersion, reason, values: result.rows[0].after_values.values }),
      requestId,
      conditional,
      version,
    );
  }

  /** Save new limits, refusing the change if someone else edited them first. */
  async update(
    actorId: string,
    key: string,
    input: PolicyUpdate,
    requestId: string,
    conditional = false,
    rollbackVersion?: number,
  ): Promise<PolicyView> {
    // Normalize before hashing so reordered JSON keys remain the same request.
    const hash = createHash('sha256')
      .update(
        JSON.stringify([
          input.scope.type,
          scopeId(input.scope),
          input.expectedVersion,
          input.values.enabled,
          input.values.imageMaxBytes,
          input.values.groupStorageMaxBytes,
          input.reason,
          rollbackVersion ?? null,
        ]),
      )
      .digest('hex');

    return transaction(this.pool, async client => {
      await lockPolicies(client, true);

      const receipt = await client.query(
        'SELECT request_hash, response FROM media.policy_receipts WHERE actor_id = $1 AND idempotency_key = $2',
        [actorId, key],
      );

      if (receipt.rowCount) {
        if (receipt.rows[0].request_hash !== hash)
          throw new MediaError(
            409,
            'IDEMPOTENCY_MISMATCH',
            'Key already used for a different policy edit',
          );
        return receipt.rows[0].response as PolicyView;
      }

      const before = await this.view(client, input.scope);
      if (before.version !== input.expectedVersion)
        throw new MediaError(
          conditional ? 412 : 409,
          'VERSION_CONFLICT',
          'Reload the policy before editing',
        );

      const changed = await client.query(
        `INSERT INTO media.policies
        (id, scope_type, scope_id, revision, enabled, image_max_bytes, group_storage_max_bytes)
        VALUES ($1,$2,$3,nextval('media.policy_revision_seq'),$4,$5,$6)
        ON CONFLICT (scope_type, scope_id) DO UPDATE SET revision = EXCLUDED.revision,
          enabled = EXCLUDED.enabled, image_max_bytes = EXCLUDED.image_max_bytes,
          group_storage_max_bytes = EXCLUDED.group_storage_max_bytes RETURNING id, revision`,
        [
          randomUUID(),
          input.scope.type,
          scopeId(input.scope),
          input.values.enabled,
          input.values.imageMaxBytes,
          input.values.groupStorageMaxBytes,
        ],
      );

      const { id, revision } = changed.rows[0];
      const view = { scope: input.scope, version: `v${revision}`, values: input.values };

      await client.query(
        `INSERT INTO media.policy_audit (id, policy_id, actor_id, request_id, reason, before_values, after_values, revision)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [randomUUID(), id, actorId, requestId, input.reason, before, view, revision],
      );

      const eventId = randomUUID();

      const event = {
        id: eventId,
        type: 'policy.changed',
        version: 1,
        source: 'media',
        occurredAt: new Date().toISOString(),
        subject: id,
        requestId,
        data: { policyId: id, revision, scope: input.scope },
      };

      await client.query('INSERT INTO media.outbox (id, event) VALUES ($1,$2)', [eventId, event]);

      await client.query('INSERT INTO media.policy_receipts VALUES ($1,$2,$3,$4)', [
        actorId,
        key,
        hash,
        view,
      ]);

      return view;
    });
  }
}
