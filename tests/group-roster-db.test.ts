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
    const created = await createRosterGroup(' Class A ', 'ana@example.org,bob@example.org', owner);
    expect(created.group).toMatchObject({ name: 'Class A', memberCount: 1, status: 'forming', ownerId: owner.id });
    expect(created.invitations).toHaveLength(2);
    const members = await db.query('SELECT role,user_id FROM memberships WHERE group_id=$1', [created.group.id]);
    expect(members.rows).toEqual([{ role: 'owner', user_id: owner.id }]);
    expect((await db.query('SELECT id FROM group_event_outbox')).rowCount).toBe(1);
    await expect(createRosterGroup('Duplicate', 'ANA@example.org,ana@example.org', owner)).rejects.toMatchObject({ statusCode: 400 });
    await expect(createRosterGroup('Self', owner.email, owner)).rejects.toMatchObject({ statusCode: 400 });
    await db.query('UPDATE group_policy SET max_size=3');
    await expect(createRosterGroup('Oversized', 'a@example.org,b@example.org,c@example.org', owner)).rejects.toMatchObject({ statusCode: 400 });
    // Force the last transaction write to fail, proving both groups and invites roll back.
    await db.query('ALTER TABLE group_event_outbox ADD CONSTRAINT refuse_event CHECK(false) NOT VALID');
    await expect(createRosterGroup('Must roll back', 'c@example.org', owner)).rejects.toThrow();
    expect((await db.query('SELECT id FROM groups')).rowCount).toBe(1);
    expect((await db.query('SELECT id FROM group_invites')).rowCount).toBe(2);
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
      const response = await app.inject({ method: 'POST', url: '/v1/groups/roster', headers, payload });
      expect(response.statusCode).toBe(201);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.json()).toMatchObject({ delivery: 'manual', group: { memberCount: 1 },
        invitations: [{ email: 'http@example.org' }] });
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
