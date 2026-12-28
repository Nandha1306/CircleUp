import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdminActor } from '../packages/member-auth/admin.js';
import { listAdminGroups, registerAdminGroupRoutes } from '../services/groups/src/admin-groups.js';

const url = process.env.GROUPS_TEST_URL;

/** Build a synthetic verified admin. */
const actorWith = (...grants: AdminActor['grants']): AdminActor => ({
  userId: randomUUID(),
  sessionId: randomUUID(),
  expiresAt: Date.now() + 60_000,
  grants,
});

// Each test token stands for one verified admin.
const actors: Record<string, AdminActor> = {
  global: actorWith({ domain: 'groups.read', type: 'global' }),
  qa: actorWith({ domain: 'groups.read', type: 'region', id: 'QA' }),
  both: actorWith(
    { domain: 'groups.read', type: 'region', id: 'QA' },
    { domain: 'groups.read', type: 'region', id: 'QB' },
  ),
  policy: actorWith({ domain: 'groups', type: 'global' }),
  moderator: actorWith({ domain: 'groups.moderate', type: 'global' }),
};

describe.skipIf(!url)('Circle totals on PostgreSQL', () => {
  const schema = 'totals_' + randomUUID().replaceAll('-', '');
  let db: pg.Pool;
  let app: FastifyInstance;

  /** Save one circle with some active members and one who has left. */
  async function addGroup(region: string, members: number, disabled = false) {
    const id = randomUUID();
    await db.query('INSERT INTO groups(id,name,region,is_disabled) VALUES($1,$2,$3,$4)', [
      id,
      'Secret name',
      region,
      disabled,
    ]);

    for (let i = 0; i <= members; i++) {
      await db.query('INSERT INTO memberships(group_id,user_id,role,status) VALUES($1,$2,$3,$4)', [
        id,
        randomUUID(),
        i === 0 && members ? 'owner' : 'member',
        i < members ? 'active' : 'left',
      ]);
    }
  }

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url, options: '-c search_path=' + schema });
    await db.query('CREATE SCHEMA ' + schema);
    for (const file of readdirSync('services/groups/migrations').sort()) {
      await db.query(readFileSync('services/groups/migrations/' + file, 'utf8'));
    }

    const minimum = (
      await db.query(`SELECT (settings->>'groupMin')::int AS n FROM group_effective_policy('QA',NULL)`)
    ).rows[0].n as number;

    for (let i = 0; i < 6; i++) await addGroup('QA', minimum);
    await addGroup('QA', minimum - 1);
    await addGroup('QA', minimum, true);
    for (let i = 0; i < 4; i++) await addGroup('QB', minimum - 1);

    app = Fastify();
    registerAdminGroupRoutes(app, {
      pool: db,
      verifier: { verify: async token => actors[token] },
    });
  }, 30000);

  afterAll(async () => {
    await app?.close();
    await db?.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await db?.end();
  });

  /** Ask for the totals as one of the admins above. */
  const ask = async (admin: string) => {
    const response = await app.inject({
      url: '/v1/admin/totals/groups',
      headers: { authorization: 'Bearer ' + admin },
    });

    return {
      status: response.statusCode,
      body: response.json(),
      cache: response.headers['cache-control'],
    };
  };

  it('counts every status the same way as the group list', async () => {
    expect(await ask('global')).toEqual({
      status: 200,
      cache: 'no-store',
      body: {
        scope: 'global',
        totals: { forming: { count: 5 }, active: { count: 6 }, disabled: { count: 1 } },
      },
    });

    const { items } = await listAdminGroups(db, actors.global, { limit: 100 });
    expect(items.filter(item => item.status === 'forming')).toHaveLength(5);
    expect(items.filter(item => item.status === 'active')).toHaveLength(6);
  });

  it('limits a regional admin and hides small numbers', async () => {
    expect((await ask('qa')).body).toEqual({
      scope: 'regions',
      totals: { forming: { fewerThan: 5 }, active: { count: 6 }, disabled: { fewerThan: 5 } },
    });

    // Two assigned regions become one sum: 1 + 4 forming circles.
    expect((await ask('both')).body.totals.forming).toEqual({ count: 5 });
  });

  it.each(['policy', 'moderator'])('refuses the %s grant', async admin => {
    const refused = await ask(admin);
    expect(refused).toMatchObject({ status: 403, cache: 'no-store' });
    expect(refused.body).not.toHaveProperty('totals');
  });
});
