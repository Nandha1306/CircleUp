import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { expect, it, vi } from 'vitest';

it.skipIf(!process.env.GROUPS_TEST_URL)('creates roster invitations atomically and never enrolls recipients', async () => {
  const schema = 'roster_' + randomUUID().replaceAll('-', '');
  const url = new URL(process.env.GROUPS_TEST_URL!);
  url.searchParams.set('options', '-c search_path=' + schema);
  const admin = new pg.Pool({ connectionString: process.env.GROUPS_TEST_URL });
  vi.stubEnv('DATABASE_URL', url.href);
  vi.stubEnv('CIRCLEUP_LOCAL', '1');
  vi.stubEnv('MEMBER_JWT_PUBLIC_KEY_FILE', '');
  vi.stubEnv('GROUP_EVENTS_ENABLED', '1');
  vi.resetModules();
  const { getPool } = await import('../services/groups/src/db.js');
  const db = getPool();
  try {
    await admin.query('CREATE SCHEMA ' + schema);
    const folder = 'services/groups/migrations/';
    for (const file of readdirSync(folder).filter(f => f.endsWith('.sql')).sort()) {
      await db.query(readFileSync(folder + file, 'utf8'));
    }
    const { createRosterGroup } = await import('../services/groups/src/repositories/roster.repository.js');
    const owner = { id: randomUUID(), email: 'owner@example.org' };
    const created = await createRosterGroup(' Class A ', 'ana@example.org,bob@example.org', owner, 'IN');
    expect(created.group).toMatchObject({ name: 'Class A', memberCount: 1, status: 'forming', ownerId: owner.id });
    expect(created.invitations).toHaveLength(2);
    const members = await db.query('SELECT role,user_id FROM memberships WHERE group_id=$1', [created.group.id]);
    expect(members.rows).toEqual([{ role: 'owner', user_id: owner.id }]);
    // Invite notices share this outbox; check the roster's membership invalidation itself.
    expect((await db.query(
      `SELECT id FROM group_event_outbox
       WHERE payload->>'type'='membership.changed' AND payload->>'subject'=$1`,
      [created.group.id],
    )).rowCount).toBe(1);
    await expect(createRosterGroup('Duplicate', 'ANA@example.org,ana@example.org', owner, 'IN')).rejects.toMatchObject({ statusCode: 400 });
    await expect(createRosterGroup('Self', owner.email, owner, 'IN')).rejects.toMatchObject({ statusCode: 400 });
    // Admin edits now live here; leave the legacy table unchanged to reproduce the bug.
    await db.query(
      `UPDATE group_scoped_policy SET settings=jsonb_set(settings,'{groupMax}','2') WHERE scope='global'`,
    );
    const exactLimit = await createRosterGroup('At limit', 'one@example.org', owner, 'IN');
    expect(exactLimit.group.status).toBe('forming');
    await expect(createRosterGroup('Oversized', 'a@example.org,b@example.org', owner, 'IN')).rejects.toMatchObject({ statusCode: 400 });
    // A regional policy must override a more permissive global policy.
    await db.query(
      `UPDATE group_scoped_policy SET settings=jsonb_set(settings,'{groupMax}','4') WHERE scope='global'`,
    );
    await db.query(
      `INSERT INTO group_scoped_policy(scope,revision,settings)
       VALUES('region:IN',100,'{"groupMin":1,"groupMax":2,"joinAgeMin":0,"joinAgeMax":120}')`,
    );
    const regional = await createRosterGroup('Regional at limit', 'regional@example.org', owner, 'IN');
    expect(regional.group.status).toBe('active');
    await expect(createRosterGroup('Regional too large', 'a@example.org,b@example.org', owner, 'IN')).rejects.toMatchObject({ statusCode: 400 });
    const organization = randomUUID();
    await db.query(
      `INSERT INTO group_scoped_policy(scope,revision,settings)
       VALUES($1,101,'{"groupMin":2,"groupMax":3,"joinAgeMin":0,"joinAgeMax":120}')`,
      ['organization:' + organization],
    );
    // Fixture only: production roster requests cannot choose an organization.
    await db.query(`ALTER TABLE groups ALTER COLUMN organization_id SET DEFAULT '${organization}'::uuid`);
    const organizational = await createRosterGroup('Organization at limit', 'org-a@example.org,org-b@example.org', owner, 'IN');
    expect(organizational.group.status).toBe('forming');
    await expect(createRosterGroup('Organization too large', 'a@example.org,b@example.org,c@example.org', owner, 'IN'))
      .rejects.toMatchObject({ statusCode: 400 });
    await db.query('ALTER TABLE groups ALTER COLUMN organization_id DROP DEFAULT');
    const beforeFailedOutbox = (await db.query('SELECT id FROM group_event_outbox ORDER BY id')).rows;
    // Force the last transaction write to fail, proving both groups and invites roll back.
    await db.query('ALTER TABLE group_event_outbox ADD CONSTRAINT refuse_event CHECK(false) NOT VALID');
    await expect(createRosterGroup('Must roll back', 'c@example.org', owner, 'IN')).rejects.toThrow();
    expect((await db.query('SELECT id FROM groups')).rowCount).toBe(4);
    expect((await db.query('SELECT user_id FROM memberships')).rowCount).toBe(4);
    expect((await db.query('SELECT id FROM group_invites')).rowCount).toBe(6);
    expect((await db.query('SELECT id FROM group_event_outbox ORDER BY id')).rows).toEqual(beforeFailedOutbox);
    await db.query('ALTER TABLE group_event_outbox DROP CONSTRAINT refuse_event');
    const { createService } = await import('../packages/server/index.js');
    const { register } = await import('../services/groups/src/routes.js');
    const app = createService('groups', register);
    try {
      const payload = { name: 'Roster HTTP', roster: 'http@example.org' };
      expect((await app.inject({ method: 'POST', url: '/v1/groups/roster', payload })).statusCode).toBe(401);
      const headers = { authorization: 'Bearer local-1' };
      expect((await app.inject({ method: 'POST', url: '/v1/groups/roster', headers,
        payload: { name: ' ', roster: payload.roster } })).statusCode).toBe(400);
      expect((await app.inject({ method: 'POST', url: '/v1/groups/roster', headers,
        payload: { ...payload, roster: 'a@example.org,b@example.org' } })).statusCode).toBe(400);
      const response = await app.inject({ method: 'POST', url: '/v1/groups/roster', headers, payload });
      expect(response.statusCode).toBe(201);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.json()).toMatchObject({ delivery: 'manual', group: { memberCount: 1 },
        invitations: [{ email: 'http@example.org' }] });
      expect(Object.keys(response.json().group).sort()).toEqual(
        ['id', 'name', 'currency', 'ownerId', 'memberCount', 'status'].sort(),
      );
    } finally {
      await app.close();
    }

  } finally {
    await db.end();
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await admin.end();
    vi.unstubAllEnvs();
  }
}, 20000);
