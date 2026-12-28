import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AdminActor } from '../packages/member-auth/admin.js';
import { assignAdminGroupOrganization } from '../services/groups/src/admin-groups.js';
import type { OrganizationCatalog } from '../services/groups/src/organization-catalog.js';

const { Pool } = pg;
const sourceRegion = 'QA';
const destinationRegion = 'QB';

function actor(grants: AdminActor['grants']): AdminActor {
  return { userId: randomUUID(), sessionId: randomUUID(), expiresAt: Date.now() + 60_000, grants };
}

describe.skipIf(process.env.GROUPS_DB_TEST !== '1')('group organization assignments', () => {
  let pool: pg.Pool;
  const groupIds: string[] = [];
  const organizationIds: string[] = [];

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    vi.stubEnv('GROUP_EVENTS_ENABLED', '1');
  });

  afterAll(async () => {
    if (groupIds.length) {
      await pool.query('DELETE FROM memberships WHERE group_id=ANY($1::uuid[])', [groupIds]);
      await pool.query('DELETE FROM groups WHERE id=ANY($1::uuid[])', [groupIds]);
    }
    for (const id of organizationIds) {
      await pool.query('DELETE FROM group_scoped_history WHERE scope=$1', ['organization:' + id]);
      await pool.query('DELETE FROM group_scoped_policy WHERE scope=$1', ['organization:' + id]);
    }
    vi.unstubAllEnvs();
    await pool.end();
  });

  async function destination(options: { min?: number; max?: number } = {}) {
    const id = randomUUID();
    organizationIds.push(id);
    const base = (await pool.query<{ settings: Record<string, number> }>(
      "SELECT settings FROM group_scoped_policy WHERE scope='global'",
    )).rows[0].settings;
    await pool.query(
      'INSERT INTO group_scoped_policy(scope,revision,settings) VALUES($1,1,$2)',
      ['organization:' + id, { ...base, groupMin: options.min ?? 2, groupMax: options.max ?? 20 }],
    );
    const metadata: OrganizationCatalog = {
      get: async organizationId => organizationId === id ? { id, name: 'School', region: destinationRegion } : undefined,
      list: async () => [{ id, name: 'School', region: destinationRegion }],
    };
    return { id, metadata };
  }

  async function seedGroup(memberCount = 2) {
    const id = randomUUID();
    groupIds.push(id);
    await pool.query('INSERT INTO groups(id,name,currency,region,is_school) VALUES($1,$2,\'INR\',$3,true)',
      [id, 'School circle', sourceRegion]);
    for (let index = 0; index < memberCount; index += 1) {
      await pool.query(
        'INSERT INTO memberships(group_id,user_id,role,status) VALUES($1,$2,$3,\'active\')',
        [id, randomUUID(), index === 0 ? 'owner' : 'member'],
      );
    }
    return id;
  }

  const moderator = actor([{ domain: 'groups.moderate', type: 'global' }]);
  const allowsMembers = async () => ({ eligible: true, needsParent: false });

  it('moves a circle once, records audit and revision, and replays the same idempotency key', async () => {
    const groupId = await seedGroup();
    const organization = await destination();
    const input = { groupId, organizationId: organization.id, idempotencyKey: randomUUID(), reason: 'Approved school move' };
    const first = await assignAdminGroupOrganization(pool, moderator, input, { organizations: organization.metadata, eligible: allowsMembers });
    const retry = await assignAdminGroupOrganization(pool, moderator, input, { organizations: organization.metadata, eligible: allowsMembers });
    expect(first.body).toMatchObject({ id: groupId, region: destinationRegion, organizationId: organization.id });
    expect(retry.body).toEqual(first.body);
    const stored = await pool.query<{ revision: number }>('SELECT membership_revision AS revision FROM groups WHERE id=$1', [groupId]);
    expect(Number(stored.rows[0].revision)).toBe(2);
    const audit = await pool.query<{ count: number }>('SELECT count(*)::int AS count FROM group_organization_audit WHERE group_id=$1', [groupId]);
    expect(audit.rows[0].count).toBe(1);
  });

  it('requires moderation permission in both source and destination regions', async () => {
    const groupId = await seedGroup();
    const organization = await destination();
    const sourceOnly = actor([{ domain: 'groups.moderate', type: 'region', id: sourceRegion }]);
    await expect(assignAdminGroupOrganization(pool, sourceOnly, {
      groupId, organizationId: organization.id, idempotencyKey: randomUUID(), reason: 'Move',
    }, { organizations: organization.metadata, eligible: allowsMembers })).rejects.toMatchObject({ statusCode: 403 });
    const destinationOnly = actor([{ domain: 'groups.moderate', type: 'region', id: destinationRegion }]);
    await expect(assignAdminGroupOrganization(pool, destinationOnly, {
      groupId, organizationId: organization.id, idempotencyKey: randomUUID(), reason: 'Move',
    }, { organizations: organization.metadata, eligible: allowsMembers })).rejects.toMatchObject({ statusCode: 403 });
  });

  it('rejects a destination whose member capacity or Identity age rule excludes current members', async () => {
    const fullGroup = await seedGroup(3);
    const small = await destination({ min: 2, max: 2 });
    await expect(assignAdminGroupOrganization(pool, moderator, {
      groupId: fullGroup, organizationId: small.id, idempotencyKey: randomUUID(), reason: 'Move',
    }, { organizations: small.metadata, eligible: allowsMembers })).rejects.toMatchObject({ code: 'POLICY_SIZE_CONFLICT' });

    const ageGroup = await seedGroup(2);
    const ageOrg = await destination();
    const identity = async () => ({ eligible: false, needsParent: false });
    await expect(assignAdminGroupOrganization(pool, moderator, {
      groupId: ageGroup, organizationId: ageOrg.id, idempotencyKey: randomUUID(), reason: 'Move',
    }, { organizations: ageOrg.metadata, eligible: identity })).rejects.toMatchObject({ code: 'POLICY_AGE_CONFLICT' });
  });
});
