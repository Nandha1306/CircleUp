import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { permits, PublicAdminVerifier, type AdminActor } from '../../../packages/member-auth/admin.js';
import { adminFor } from '../../../packages/member-auth/requests.js';
import { uuid } from '../../../packages/member-auth/server.js';
import { totalsView, type Totals } from '../../../packages/member-auth/totals.js';
import { getPool } from './db.js';
import { bump, type JoinPolicy } from './joining.js';
import { groupOrganizationCatalog, type OrganizationCatalog } from './organization-catalog.js';

// The list, moderation and the totals must agree on what each status means.
// Needs a query over groups g joined to active memberships m, grouped by g.id.
const GROUP_STATUS = `CASE
    WHEN g.is_disabled THEN 'disabled'
    WHEN COUNT(m.user_id) >= (
      SELECT (settings->>'groupMin')::int
      FROM group_effective_policy(g.region, g.organization_id::text)
    ) THEN 'active'
    ELSE 'forming'
  END`;

export interface AdminGroupItem {
  id: string;
  name: string;
  currency: string;
  status: 'forming' | 'active' | 'disabled';
  ownerId: string;
  memberCount: number;
  region: string;
  organizationId: string | null;
}

export interface AdminGroupsPage {
  items: AdminGroupItem[];
  nextCursor?: string;
}

export class AdminGroupError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface CursorPayload {
  createdAt: string;
  id: string;
}

function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): CursorPayload {
  try {
    if (raw.length > 512) throw new Error('Invalid cursor');
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as CursorPayload;
    if (
      !parsed ||
      typeof parsed.createdAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(parsed.createdAt) ||
      Number.isNaN(Date.parse(parsed.createdAt)) ||
      typeof parsed.id !== 'string' ||
      !uuid.test(parsed.id)
    ) {
      throw new Error('Invalid cursor');
    }
    return parsed;
  } catch {
    throw new AdminGroupError(400, 'INVALID_CURSOR', 'Invalid pagination cursor');
  }
}

function hashModerationRequest(action: string, reason: string): string {
  return createHash('sha256').update(JSON.stringify({ action, reason })).digest('hex');
}

function readRegionsForGrant(actor: AdminActor, domain: 'groups.read' | 'groups.moderate'): {
  global: boolean;
  regions: string[];
} {
  let global = false;
  const regions = new Set<string>();
  for (const grant of actor.grants) {
    if (grant.domain !== domain) continue;
    if (grant.type === 'global') {
      global = true;
    } else if (grant.type === 'region' && grant.id) {
      regions.add(grant.id.toUpperCase());
    }
  }
  return { global, regions: [...regions] };
}

/** List groups visible to the admin's global or regional `groups.read` grants. */
export async function listAdminGroups(
  pool: pg.Pool,
  actor: AdminActor,
  options: { cursor?: string; limit?: number } = {},
): Promise<AdminGroupsPage> {
  const scope = readRegionsForGrant(actor, 'groups.read');
  if (!scope.global && scope.regions.length === 0) {
    throw new AdminGroupError(403, 'ADMIN_REQUIRED', 'Missing groups.read permission');
  }

  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 20), 1), 100);
  const cursor = options.cursor ? decodeCursor(options.cursor) : null;

  const params: unknown[] = [];
  const where: string[] = [];

  if (!scope.global) {
    params.push(scope.regions);
    where.push(`UPPER(g.region) = ANY($${params.length}::text[])`);
  }

  if (cursor) {
    params.push(cursor.createdAt, cursor.id);
    where.push(`(g.created_at, g.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
  }

  params.push(limit + 1);
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const { rows } = await pool.query<AdminGroupItem & { createdAt: string }>(
    `SELECT
      g.id,
      g.name,
      g.currency,
      ${GROUP_STATUS} AS status,
      g.region,
      g.organization_id AS "organizationId",
      CASE
        WHEN g.is_disabled THEN 'disabled'
        WHEN COUNT(m.user_id) >= (
          SELECT (settings->>'groupMin')::int
          FROM group_effective_policy(g.region, g.organization_id::text)
        ) THEN 'active'
        ELSE 'forming'
      END AS status,
      COALESCE(
        MAX(CASE WHEN m.role = 'owner' THEN m.user_id::text END),
        '00000000-0000-0000-0000-000000000000'
      ) AS "ownerId",
      COUNT(m.user_id)::int AS "memberCount",
      to_char(
        g.created_at AT TIME ZONE 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
      ) AS "createdAt"
    FROM groups g
    LEFT JOIN memberships m ON m.group_id = g.id AND m.status = 'active'
    ${whereSql}
    GROUP BY g.id
    ORDER BY g.created_at DESC, g.id DESC
    LIMIT $${params.length}`,
    params,
  );

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = pageRows[pageRows.length - 1];

  return {
    items: pageRows.map(row => ({
      id: row.id,
      name: row.name,
      currency: row.currency,
      status: row.status,
      ownerId: row.ownerId,
      memberCount: row.memberCount,
      region: row.region,
      organizationId: row.organizationId,
    })),
    ...(hasMore && last
      ? { nextCursor: encodeCursor({ createdAt: last.createdAt, id: last.id }) }
      : {}),
  };
}

/** Count groups by status within the admin's `groups.read` grants. */
export async function adminGroupTotals(pool: pg.Pool, actor: AdminActor): Promise<Totals> {
  const scope = readRegionsForGrant(actor, 'groups.read');
  if (!scope.global && scope.regions.length === 0) {
    throw new AdminGroupError(403, 'ADMIN_REQUIRED', 'Missing groups.read permission');
  }

  const { rows } = await pool.query<{ status: AdminGroupItem['status']; count: number }>(
    `SELECT status, COUNT(*)::int AS count
     FROM (
       SELECT ${GROUP_STATUS} AS status
       FROM groups g
       LEFT JOIN memberships m ON m.group_id = g.id AND m.status = 'active'
       WHERE $1::boolean OR UPPER(g.region) = ANY($2::text[])
       GROUP BY g.id
     ) statuses
     GROUP BY status`,
    [scope.global, scope.regions],
  );

  // SQL returns no row for a status that no group has, so start each one at 0.
  const counts = { forming: 0, active: 0, disabled: 0 };
  for (const row of rows) counts[row.status] = row.count;

  return totalsView(scope, counts);
}

/** Disable or restore a group transactionally with audit logging and idempotency. */
export async function moderateAdminGroup(
  pool: pg.Pool,
  actor: AdminActor,
  input: {
    groupId: string;
    idempotencyKey: string;
    action: string;
    reason: string;
  },
): Promise<{ statusCode: number; body: AdminGroupItem }> {
  if (!uuid.test(input.groupId)) {
    throw new AdminGroupError(400, 'INVALID_GROUP_ID', 'Invalid groupId');
  }

  const idempotencyKey = input.idempotencyKey.trim();
  if (!idempotencyKey || idempotencyKey.length > 200) {
    throw new AdminGroupError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required');
  }

  if (input.action !== 'disable' && input.action !== 'restore') {
    throw new AdminGroupError(400, 'INVALID_ACTION', 'Action must be disable or restore');
  }

  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!reason || reason.length > 1000) {
    throw new AdminGroupError(400, 'INVALID_REASON', 'A non-empty reason (max 1000 chars) is required');
  }

  const requestHash = hashModerationRequest(input.action, reason);
  const nextDisabled = input.action === 'disable';

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const {
      rows: [locked],
    } = await client.query<{ id: string; region: string; is_disabled: boolean }>(
      `SELECT id, region, is_disabled FROM groups WHERE id = $1 FOR UPDATE`,
      [input.groupId],
    );

    if (!locked) {
      throw new AdminGroupError(404, 'GROUP_NOT_FOUND', 'Group not found');
    }

    if (!permits(actor, 'groups.moderate', { type: 'region', id: locked.region })) {
      throw new AdminGroupError(403, 'ADMIN_REQUIRED', 'Missing groups.moderate permission for region');
    }

    const {
      rows: [existing],
    } = await client.query<{
      request_hash: string;
      status_code: number;
      response_body: AdminGroupItem;
    }>(
      `SELECT request_hash, status_code, response_body
       FROM admin_group_idempotency
       WHERE actor_id = $1 AND group_id = $2 AND idempotency_key = $3`,
      [actor.userId, input.groupId, idempotencyKey],
    );

    if (existing) {
      if (existing.request_hash !== requestHash) {
        throw new AdminGroupError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'Idempotency-Key already used with a different request payload',
        );
      }
      await client.query('COMMIT');
      return { statusCode: existing.status_code, body: existing.response_body };
    }

    // Restoring a circle also undoes the owner's deletion.
    await client.query(`UPDATE groups SET is_disabled = $2,
      closed_at = CASE WHEN $2 THEN closed_at END, closed_by = CASE WHEN $2 THEN closed_by END
      WHERE id = $1`, [
      input.groupId,
      nextDisabled,
    ]);

    await client.query(
      `INSERT INTO group_moderation_audit (
        group_id, actor_id, action, reason, previous_disabled, next_disabled
      ) VALUES ($1, $2, $3, $4, $5, $6)`,
      [input.groupId, actor.userId, input.action, reason, locked.is_disabled, nextDisabled],
    );

    const {
      rows: [groupDto],
    } = await client.query<AdminGroupItem>(
      `SELECT
        g.id,
        g.name,
        g.currency,
        ${GROUP_STATUS} AS status,
        g.region,
        g.organization_id AS "organizationId",
        CASE
          WHEN g.is_disabled THEN 'disabled'
          WHEN COUNT(m.user_id) >= (
            SELECT (settings->>'groupMin')::int
            FROM group_effective_policy(g.region, g.organization_id::text)
          ) THEN 'active'
          ELSE 'forming'
        END AS status,
        COALESCE(
          MAX(CASE WHEN m.role = 'owner' THEN m.user_id::text END),
          '00000000-0000-0000-0000-000000000000'
        ) AS "ownerId",
        COUNT(m.user_id)::int AS "memberCount"
      FROM groups g
      LEFT JOIN memberships m ON m.group_id = g.id AND m.status = 'active'
      WHERE g.id = $1
      GROUP BY g.id`,
      [input.groupId],
    );

    await client.query(
      `INSERT INTO admin_group_idempotency (
        actor_id, group_id, idempotency_key, request_hash, status_code, response_body
      ) VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [actor.userId, input.groupId, idempotencyKey, requestHash, 200, JSON.stringify(groupDto)],
    );

    await client.query('COMMIT');
    return { statusCode: 200, body: groupDto };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

let cachedVerifier: PublicAdminVerifier | undefined;

async function getAdminVerifier(): Promise<PublicAdminVerifier> {
  if (cachedVerifier) return cachedVerifier;
  const pem = process.env.ADMIN_JWT_PUBLIC_KEY;
  if (!pem) {
    throw new AdminGroupError(503, 'ADMIN_AUTH_UNAVAILABLE', 'Admin verifier is not configured');
  }
  const { importSPKI } = await import('jose');
  const publicKey = await importSPKI(pem, 'ES256');
  cachedVerifier = new PublicAdminVerifier({
    publicKey,
    issuer: process.env.ADMIN_JWT_ISSUER ?? 'circleup-identity',
    audience: process.env.ADMIN_JWT_AUDIENCE ?? 'circleup',
    keyId: process.env.ADMIN_JWT_KEY_ID ?? 'admin-key-1',
  });
  return cachedVerifier;
}

async function authenticateAdmin(
  request: FastifyRequest,
  verifierOverride?: { verify(token: string): Promise<AdminActor> },
): Promise<AdminActor> {
  if (!verifierOverride) {
    const shared = adminFor(request);
    if (shared) return shared;
  }
  const auth = request.headers.authorization;
  if (!auth?.startsWith('Bearer ')) {
    throw new AdminGroupError(401, 'UNAUTHORIZED', 'Missing bearer token');
  }
  const token = auth.slice('Bearer '.length).trim();
  if (!token) {
    throw new AdminGroupError(401, 'UNAUTHORIZED', 'Missing bearer token');
  }
  const verifier = verifierOverride ?? (await getAdminVerifier());
  return verifier.verify(token);
}

function sendAdminError(reply: FastifyReply, error: unknown) {
  if (error instanceof AdminGroupError) {
    return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  }
  if (
    error &&
    typeof error === 'object' &&
    'status' in error &&
    typeof (error as { status: unknown }).status === 'number'
  ) {
    const memberErr = error as { status: number; code?: string; message?: string };
    return reply
      .code(memberErr.status)
      .send({ error: memberErr.code ?? 'ADMIN_REQUIRED', message: memberErr.message ?? 'Forbidden' });
  }
  throw error;
}

/** Register the admin group list, totals and moderation routes. */
/** Update a circle's organization and region after checking its current members. */
export async function assignAdminGroupOrganization(
  pool: pg.Pool,
  actor: AdminActor,
  input: { groupId: string; organizationId: string | null; idempotencyKey: string; reason: string },
  dependencies: {
    organizations: OrganizationCatalog;
    eligible?: (user: { id: string }, policy: JoinPolicy) => Promise<{ eligible: boolean; needsParent: boolean }>;
  },
): Promise<{ statusCode: number; body: AdminGroupItem }> {
  if (!uuid.test(input.groupId)) throw new AdminGroupError(400, 'INVALID_GROUP_ID', 'Invalid groupId');
  const idempotencyKey = input.idempotencyKey.trim();
  if (!idempotencyKey || idempotencyKey.length > 180) {
    throw new AdminGroupError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required');
  }
  const reason = input.reason.trim();
  if (!reason || reason.length > 1000) {
    throw new AdminGroupError(400, 'INVALID_REASON', 'A non-empty reason (max 1000 chars) is required');
  }
  if (input.organizationId !== null && !uuid.test(input.organizationId)) {
    throw new AdminGroupError(400, 'INVALID_ORGANIZATION_ID', 'Invalid organizationId');
  }
  const organizationId = input.organizationId?.toLowerCase() ?? null;
  if (!dependencies.eligible) {
    throw new AdminGroupError(503, 'ELIGIBILITY_UNAVAILABLE', 'Identity eligibility is unavailable');
  }

  const { rows: [observed] } = await pool.query<{ region: string }>(
    'SELECT region FROM groups WHERE id=$1', [input.groupId],
  );
  if (!observed) throw new AdminGroupError(404, 'GROUP_NOT_FOUND', 'Group not found');
  if (!permits(actor, 'groups.moderate', { type: 'region', id: observed.region })) {
    throw new AdminGroupError(403, 'ADMIN_REQUIRED', 'Missing groups.moderate permission for source region');
  }
  const destination = organizationId ? await dependencies.organizations.get(organizationId) : undefined;
  if (organizationId && !destination) {
    throw new AdminGroupError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found');
  }
  if (destination && !/^[A-Z]{2}$/.test(destination.region)) {
    throw new AdminGroupError(503, 'ORGANIZATION_METADATA_INVALID', 'Organization metadata is unavailable');
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [group] } = await client.query<{
      id: string; region: string; organizationId: string | null;
    }>('SELECT id,region,organization_id AS "organizationId" FROM groups WHERE id=$1 FOR UPDATE', [input.groupId]);
    if (!group) throw new AdminGroupError(404, 'GROUP_NOT_FOUND', 'Group not found');

    const destinationRegion = destination?.region ?? group.region;
    if (!permits(actor, 'groups.moderate', { type: 'region', id: group.region }) ||
        !permits(actor, 'groups.moderate', { type: 'region', id: destinationRegion })) {
      throw new AdminGroupError(403, 'ADMIN_REQUIRED', 'Missing groups.moderate permission for source or destination region');
    }

    const key = 'organization:' + idempotencyKey;
    const requestHash = createHash('sha256')
      .update(JSON.stringify(['organization', organizationId, destinationRegion, reason]))
      .digest('hex');
    const { rows: [existing] } = await client.query<{ request_hash: string; status_code: number; response_body: AdminGroupItem }>(
      'SELECT request_hash,status_code,response_body FROM admin_group_idempotency WHERE actor_id=$1 AND group_id=$2 AND idempotency_key=$3',
      [actor.userId, input.groupId, key],
    );
    if (existing) {
      if (existing.request_hash !== requestHash) {
        throw new AdminGroupError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key already used with different organization data');
      }
      await client.query('COMMIT');
      return { statusCode: existing.status_code, body: existing.response_body };
    }
    if (group.organizationId === organizationId) {
      throw new AdminGroupError(409, 'NO_CHANGE', 'The circle already has this organization');
    }

    await client.query("SELECT pg_advisory_xact_lock_shared(hashtext('groups:scoped-policy'))");
    const { rows: [policy] } = await client.query<JoinPolicy>(
      `SELECT (p.settings->>'groupMin')::int AS min_size,
              (p.settings->>'joinAgeMin')::int AS min_age,
              (p.settings->>'joinAgeMax')::int AS max_age,
              (p.settings->>'groupMax')::int AS max_size, p.revision
       FROM group_effective_policy($1,$2) p`,
      [destinationRegion, organizationId],
    );
    if (!policy) throw new AdminGroupError(503, 'POLICY_UNAVAILABLE', 'Destination policy is unavailable');

    const { rows: members } = await client.query<{ userId: string }>(
      "SELECT user_id AS \"userId\" FROM memberships WHERE group_id=$1 AND status='active' ORDER BY user_id",
      [input.groupId],
    );
    if (members.length < policy.min_size || members.length > policy.max_size) {
      throw new AdminGroupError(409, 'POLICY_SIZE_CONFLICT', 'Current member count does not fit the destination policy');
    }
    for (const member of members) {
      const decision = await dependencies.eligible({ id: member.userId }, policy);
      if (!decision.eligible) {
        throw new AdminGroupError(409, 'POLICY_AGE_CONFLICT', 'A current member does not fit the destination age policy');
      }
    }

    await client.query('UPDATE groups SET organization_id=$2,region=$3 WHERE id=$1',
      [input.groupId, organizationId, destinationRegion]);
    const owner = members[0]?.userId ?? actor.userId;
    await bump(client, input.groupId, owner, 'organization_changed');
    await client.query(
      `INSERT INTO group_organization_audit(
        group_id,actor_id,reason,previous_organization_id,next_organization_id,previous_region,next_region
      ) VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [input.groupId, actor.userId, reason, group.organizationId, organizationId, group.region, destinationRegion],
    );
    const { rows: [body] } = await client.query<AdminGroupItem>(
      `SELECT g.id,g.name,g.currency,g.region,g.organization_id AS "organizationId",
        CASE WHEN g.is_disabled THEN 'disabled'
          WHEN COUNT(m.user_id) >= (SELECT (settings->>'groupMin')::int FROM group_effective_policy(g.region,g.organization_id::text))
          THEN 'active' ELSE 'forming' END AS status,
        COALESCE(MAX(CASE WHEN m.role='owner' THEN m.user_id::text END),
          '00000000-0000-0000-0000-000000000000') AS "ownerId", COUNT(m.user_id)::int AS "memberCount"
       FROM groups g LEFT JOIN memberships m ON m.group_id=g.id AND m.status='active'
       WHERE g.id=$1 GROUP BY g.id`,
      [input.groupId],
    );
    await client.query(
      `INSERT INTO admin_group_idempotency(actor_id,group_id,idempotency_key,request_hash,status_code,response_body)
       VALUES($1,$2,$3,$4,200,$5::jsonb)`,
      [actor.userId, input.groupId, key, requestHash, JSON.stringify(body)],
    );
    await client.query('COMMIT');
    return { statusCode: 200, body };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function organizationStudents(
  pool: pg.Pool,
  organizationId: string,
  names: ((ids: string[]) => Promise<{ id: string; displayName: string }[]>) | undefined,
  allowedRegions?: string[],
): Promise<{ items: { groupId: string; groupName: string; students: { userId: string; displayName: string }[] }[]; truncated: boolean }> {
  if (!names) throw new AdminGroupError(503, 'PROFILE_UNAVAILABLE', 'Student names are unavailable');
  const { rows } = await pool.query<{ groupId: string; groupName: string; userId: string }>(
    `SELECT g.id AS "groupId",g.name AS "groupName",m.user_id AS "userId"
     FROM groups g JOIN memberships m ON m.group_id=g.id AND m.status='active'
     WHERE g.organization_id=$1 AND g.is_school AND m.role!='owner'
       AND ($2::text[] IS NULL OR UPPER(g.region)=ANY($2::text[]))
     ORDER BY g.created_at DESC,g.id,m.user_id LIMIT 5001`,
    [organizationId, allowedRegions ?? null],
  );
  const truncated = rows.length > 5000;
  const page = rows.slice(0, 5000);
  const profiles = await names([...new Set(page.map(row => row.userId))]);
  const displayNames = new Map(profiles.map(profile => [profile.id, profile.displayName]));
  const groups = new Map<string, { groupId: string; groupName: string; students: { userId: string; displayName: string }[] }>();
  for (const row of page) {
    const group = groups.get(row.groupId) ?? { groupId: row.groupId, groupName: row.groupName, students: [] };
    group.students.push({ userId: row.userId, displayName: displayNames.get(row.userId) ?? 'Member' });
    groups.set(row.groupId, group);
  }
  return { items: [...groups.values()], truncated };
}

/** Read public circle labels for the authorized report page, without persisting them in Admin. */
export async function reportGroupNames(pool: pg.Pool, actor: AdminActor, value: unknown) {
  if (!permits(actor, 'reports', { type: 'global' })) {
    throw new AdminGroupError(403, 'ADMIN_SCOPE_DENIED', 'Reports permission required');
  }

  const body = value as { ids?: unknown } | null;

  if (
    !body || Object.keys(body).length !== 1 || !Array.isArray(body.ids) ||
    body.ids.length > 100 || body.ids.some(id => typeof id !== 'string' || !uuid.test(id))
  ) throw new AdminGroupError(400, 'INVALID_IDS', 'Use up to 100 circle ids');

  const { rows } = await pool.query<{ id: string; name: string }>(
    'SELECT id,name FROM groups WHERE id=ANY($1::uuid[])',
    [body.ids],
  );

  return { items: rows };
}

/** Register group moderation and organization management routes. */
export function registerAdminGroupRoutes(
  app: FastifyInstance,
  deps: {
    pool?: pg.Pool;
    verifier?: { verify(token: string): Promise<AdminActor> };
    organizations?: OrganizationCatalog;
    eligible?: (user: { id: string }, policy: JoinPolicy) => Promise<{ eligible: boolean; needsParent: boolean }>;
    names?: (ids: string[]) => Promise<{ id: string; displayName: string }[]>;
  } = {},
) {
  const organizations = groupOrganizationCatalog(app, deps.organizations);

  app.post('/v1/admin/groups/names', async (request, reply) => {
    try {
      const actor = await authenticateAdmin(request, deps.verifier);

      return await reportGroupNames(deps.pool ?? getPool(), actor, request.body);
    } catch (error) {
      return sendAdminError(reply, error);
    }
  });

  app.get('/v1/admin/groups/organizations', async (request, reply) => {
    try {
      const actor = await authenticateAdmin(request, deps.verifier);
      const scope = readRegionsForGrant(actor, 'groups.read');
      if (!scope.global && !scope.regions.length) {
        throw new AdminGroupError(403, 'ADMIN_REQUIRED', 'Missing groups.read permission');
      }
      const items = await organizations.list();
      return reply.header('Cache-Control', 'no-store').send({
        items: scope.global ? items : items.filter(item => scope.regions.includes(item.region.toUpperCase())),
      });
    } catch (error) {
      return sendAdminError(reply, error);
    }
  });

  app.get<{ Params: { organizationId: string } }>(
    '/v1/admin/groups/organizations/:organizationId/students',
    async (request, reply) => {
      try {
        const actor = await authenticateAdmin(request, deps.verifier);
        const scope = readRegionsForGrant(actor, 'groups.read');
        if (!scope.global && !scope.regions.length) {
          throw new AdminGroupError(403, 'ADMIN_REQUIRED', 'Missing groups.read permission');
        }
        if (!uuid.test(request.params.organizationId)) {
          throw new AdminGroupError(400, 'INVALID_ORGANIZATION_ID', 'Invalid organizationId');
        }
        const organization = await organizations.get(request.params.organizationId);
        if (!organization) throw new AdminGroupError(404, 'ORGANIZATION_NOT_FOUND', 'Organization not found');
        if (!permits(actor, 'groups.read', { type: 'region', id: organization.region })) {
          throw new AdminGroupError(403, 'ADMIN_REQUIRED', 'Missing groups.read permission for organization region');
        }
        const result = await organizationStudents(
          deps.pool ?? getPool(), request.params.organizationId, deps.names,
          scope.global ? undefined : scope.regions,
        );
        return reply.header('Cache-Control', 'no-store').send(result);
      } catch (error) {
        return sendAdminError(reply, error);
      }
    },
  );

  app.put<{
    Params: { groupId: string };
    Body: { organizationId?: unknown; reason?: unknown };
  }>('/v1/admin/groups/:groupId/organization', async (request, reply) => {
    try {
      const actor = await authenticateAdmin(request, deps.verifier);
      const key = typeof request.headers['idempotency-key'] === 'string'
        ? request.headers['idempotency-key'] : '';
      const organizationId = request.body?.organizationId;
      if (organizationId !== null && typeof organizationId !== 'string') {
        throw new AdminGroupError(400, 'INVALID_ORGANIZATION_ID', 'organizationId must be a UUID or null');
      }
      const result = await assignAdminGroupOrganization(
        deps.pool ?? getPool(), actor, {
          groupId: request.params.groupId,
          organizationId,
          idempotencyKey: key,
          reason: typeof request.body?.reason === 'string' ? request.body.reason : '',
        },
        { organizations, eligible: deps.eligible },
      );
      return reply.code(result.statusCode).send(result.body);
    } catch (error) {
      return sendAdminError(reply, error);
    }
  });

  app.get<{ Querystring: { cursor?: string; limit?: string } }>(
    '/v1/admin/groups',
    {
      onRequest: async (_request, reply) => {
        reply.header('Cache-Control', 'no-store');
      },
    },
    async (request, reply) => {
      try {
        const actor = await authenticateAdmin(request, deps.verifier);
        const rawLimit = request.query.limit;
        const limit = rawLimit !== undefined ? Number(rawLimit) : undefined;
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100)) {
          throw new AdminGroupError(400, 'INVALID_LIMIT', 'limit must be an integer between 1 and 100');
        }
        const page = await listAdminGroups(deps.pool ?? getPool(), actor, {
          cursor: request.query.cursor,
          limit,
        });
        return reply.code(200).send(page);
      } catch (error) {
        return sendAdminError(reply, error);
      }
    },
  );

  app.get(
    '/v1/admin/totals/groups',
    {
      onRequest: async (_request, reply) => {
        reply.header('Cache-Control', 'no-store');
      },
    },
    async (request, reply) => {
      try {
        const actor = await authenticateAdmin(request, deps.verifier);

        return await adminGroupTotals(deps.pool ?? getPool(), actor);
      } catch (error) {
        return sendAdminError(reply, error);
      }
    },
  );

  app.post<{
    Params: { groupId: string };
    Body: { action?: unknown; reason?: unknown };
  }>(
    '/v1/admin/groups/:groupId/moderation',
    {
      onRequest: async (_request, reply) => {
        reply.header('Cache-Control', 'no-store');
      },
    },
    async (request, reply) => {
      try {
        const actor = await authenticateAdmin(request, deps.verifier);
        const idempotencyKey =
          typeof request.headers['idempotency-key'] === 'string'
            ? request.headers['idempotency-key']
            : '';
        const result = await moderateAdminGroup(deps.pool ?? getPool(), actor, {
          groupId: request.params.groupId,
          idempotencyKey,
          action: typeof request.body?.action === 'string' ? request.body.action : '',
          reason: typeof request.body?.reason === 'string' ? request.body.reason : '',
        });
        return reply.code(result.statusCode).send(result.body);
      } catch (error) {
        return sendAdminError(reply, error);
      }
    },
  );
}
