import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AdminActor } from '../packages/member-auth/admin.js';
import { createService } from '../packages/server/index.js';
import { AdminService } from '../services/identity/src/admin.js';
import { createIdentityPool } from '../services/identity/src/registration/database.js';
import { migrateIdentity } from '../services/identity/src/registration/migrate.js';
import { register, type IdentityDependencies } from '../services/identity/src/routes.js';
import { testTokens } from './helpers/identity-fixtures.js';

describe.skipIf(process.env.IDENTITY_DB_TEST !== '1')('Account totals on PostgreSQL', () => {
  // This database is shared with other tests, so these regions and ids belong to this file only.
  const [region, emptyRegion] = ['VT', 'VU'];
  const ids = Array.from({ length: 8 }, () => randomUUID());
  const adminId = ids[0];
  let pool: ReturnType<typeof createIdentityPool>;
  let keys: Awaited<ReturnType<typeof testTokens>>;
  let app: FastifyInstance;
  let directory: string;
  let sessionId: string;

  beforeAll(async () => {
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    pool = createIdentityPool();
    await migrateIdentity(pool);
    keys = await testTokens();
    directory = mkdtempSync(join(tmpdir(), 'circleup-totals-'));

    // Six active accounts and two suspended ones.
    for (const [index, id] of ids.entries()) {
      await pool.query(
        `INSERT INTO identity.accounts
           (id,email,email_verified_at,display_name,date_of_birth,region,consent_version,registration_policy_version,suspended)
         VALUES($1,$2,now(),'Secret name','2000-01-01',$3,'v1',1,$4)`,
        [id, id + '@example.test', region, index >= 6],
      );
    }

    sessionId = randomUUID();
    await pool.query(
      `INSERT INTO identity.sessions(id,account_id,expires_at) VALUES($1,$2,now()+interval '1 hour')`,
      [sessionId, adminId],
    );

    const grantsFile = join(directory, 'grants.json');
    app = createService('identity', instance =>
      register(instance, {
        admin: new AdminService(pool, {} as never, keys.tokens, grantsFile),
      } as IdentityDependencies),
    );
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await app?.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
    if (!pool) return;
    await pool.query('DELETE FROM identity.sessions WHERE account_id=$1', [adminId]);
    await pool.query('DELETE FROM identity.accounts WHERE id=ANY($1::uuid[])', [ids]);
    await pool.end();
  });

  /** Ask with these grants in the token; the operator's file may allow fewer. */
  async function ask(grants: AdminActor['grants'], provisioned = grants) {
    writeFileSync(
      join(directory, 'grants.json'),
      JSON.stringify([{ accountId: adminId, secret: 'A'.repeat(32), grants: provisioned }]),
    );
    const identity = { accountId: adminId, sessionId, email: adminId + '@example.test' };
    const response = await app.inject({
      url: '/v1/admin/totals/accounts',
      headers: { authorization: 'Bearer ' + (await keys.tokens.issueAdmin(identity, grants)) },
    });

    return {
      status: response.statusCode,
      body: response.json(),
      cache: response.headers['cache-control'],
    };
  }

  it('counts one region and hides small numbers', async () => {
    expect(await ask([{ domain: 'users.read', type: 'region', id: region }])).toEqual({
      status: 200,
      cache: 'no-store',
      body: {
        scope: 'regions',
        totals: { active: { count: 6 }, suspended: { fewerThan: 5 } },
      },
    });

    const empty = await ask([{ domain: 'users.read', type: 'region', id: emptyRegion }]);
    expect(empty.body.totals).toEqual({ active: { fewerThan: 5 }, suspended: { fewerThan: 5 } });
  });

  it('gives a global admin exact numbers for every region', async () => {
    const { body } = await ask([{ domain: 'users.read', type: 'global' }]);

    // Other tests may add accounts to the shared database, so only the lower limit is known.
    expect(body.scope).toBe('global');
    expect(body.totals.active.count).toBeGreaterThanOrEqual(6);
    expect(body.totals.suspended.count).toBeGreaterThanOrEqual(2);
  });

  it('refuses other permissions, a removed grant and a missing token', async () => {
    const read: AdminActor['grants'] = [{ domain: 'users.read', type: 'global' }];

    for (const refused of [
      await ask([{ domain: 'identity', type: 'global' }]),
      await ask([{ domain: 'users.moderate', type: 'global' }]),
      await ask(read, [{ domain: 'reports', type: 'global' }]),
    ]) {
      expect(refused).toMatchObject({ status: 403, cache: 'no-store' });
      expect(refused.body).not.toHaveProperty('totals');
    }

    expect((await app.inject('/v1/admin/totals/accounts')).statusCode).toBe(401);
  });
});
