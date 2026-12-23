import { it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { getPool } from '../services/groups/src/db.js';
import { startMembership } from '../services/groups/src/membership.js';
import { createService } from '../packages/server/index.js';
import { register } from '../services/location/src/routes.js';

// Use the actual Groups RPC with synthetic accounts inside a disposable schema.
it.skipIf(!process.env.GROUPS_TEST_URL)(
  'enforces location consent, ordering, revocation and policy on PostgreSQL',
  async () => {
    const schema = 'loc_' + randomUUID().replaceAll('-', '');
    const url = new URL(process.env.GROUPS_TEST_URL!);
    url.searchParams.set('options', '-c search_path=' + schema);
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('DATABASE_URL', url.href);
    vi.stubEnv('LOCATION_DATABASE_URL', url.href);
    const db = getPool();
    const { server, port } = await startMembership(0);
    vi.stubEnv('LOCATION_GROUPS_PORT', String(port));
    const app = createService('location', register);
    const gid = randomUUID();
    const base = '/v1/groups/' + gid + '/location';
    const call = (
      method: 'GET' | 'POST' | 'DELETE' | 'PUT',
      path: string,
      payload?: object,
      user = '1',
      key: string = randomUUID(),
    ) =>
      app.inject({
        method,
        url: path.startsWith('/v1/') ? path : base + path,
        payload,
        headers: {
          authorization: 'Bearer local-' + user,
          'idempotency-key': key,
        },
      });
    try {
      await db.query('CREATE SCHEMA ' + schema);
      for (const path of [
        'groups/migrations/001_group_foundation',
        'groups/migrations/002_invites',
        'groups/migrations/003_policy_version',
        'groups/migrations/004_event_outbox',
        'groups/migrations/005_scoped_policy',
        'location/migrations/001_location',
        'location/migrations/002_organization_scope',
        'location/migrations/003_event_outbox',
        'location/migrations/004_policy_history',
      ])
        await db.query(readFileSync('services/' + path + '.sql', 'utf8'));
      await db.query(
        "INSERT INTO groups(id,name,region) VALUES($1,'Test','IN')",
        [gid],
      );
      for (const n of ['1', '2', '3'])
        await db.query(
          'INSERT INTO memberships(group_id,user_id,role) VALUES($1,$2,$3)',
          [
            gid,
            'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replaceAll('x', n),
            n === '1' ? 'owner' : 'member',
          ],
        );
      expect((await app.inject('/readyz')).statusCode).toBe(200);
      expect((await call('GET', '', undefined, '4')).statusCode).toBe(403);
      const start = (seconds = 90, key: string = randomUUID()) =>
        call('POST', '/shares', { durationSeconds: seconds }, '1', key);
      expect((await start(901)).statusCode).toBe(400);
      const key = randomUUID();
      const first = await start(90, key);
      expect(first.statusCode, first.body).toBe(201);
      const path = '/shares/' + first.json().id;
      expect((await start(90, key)).json()).toEqual(first.json());
      expect((await start(100, key)).statusCode).toBe(409);
      const position = { latitude: 0, longitude: 0 };
      const write = (p: string, sequence: number) =>
        call('PUT', p + '/point', {
          ...position,
          sequence,
          capturedAt: new Date().toISOString(),
        });
      const snapshot = async () =>
        (await call('GET', '', undefined, '2')).json();
      expect((await write(path, 2)).statusCode).toBe(204);
      await write(path, 1);
      expect((await snapshot()).shares[0].latestPoint.sequence).toBe(2);
      await db.query(
        "UPDATE location_points SET expires=now()-interval '1 second'",
      );
      await write(path, 2);
      expect((await snapshot()).shares[0].latestPoint).toBeUndefined();
      expect((await call('DELETE', path, undefined, '2')).statusCode).toBe(404);
      const [update, stop] = await Promise.all([
        write(path, 3),
        call('DELETE', path),
      ]);
      expect([204, 409]).toContain(update.statusCode);
      expect(stop.statusCode).toBe(204);
      expect((await write(path, 4)).statusCode).toBe(409);
      expect((await snapshot()).shares).toEqual([]);
      expect((await db.query('SELECT * FROM location_points')).rowCount).toBe(
        0,
      );
      const expired = '/shares/' + (await start()).json().id;
      await db.query(
        "UPDATE location_shares SET ends=now()-interval '1 second'",
      );
      expect((await write(expired, 1)).statusCode).toBe(409);
      const active = '/shares/' + (await start()).json().id;
      expect((await call('POST', '/pins', position)).statusCode).toBe(201);
      expect((await snapshot()).pins).toHaveLength(1);
      const admin = '/v1/admin/policies/location';
      const edit = {
        scope: { type: 'global' },
        expectedVersion: 'v1',
        values: {
          enabled: false,
          maxShareSeconds: 900,
          pinLifetimeSeconds: 300,
        },
        reason: 'Test disable',
      };
      expect((await call('PUT', admin, edit)).statusCode).toBe(403);
      const regional = await call(
        'PUT',
        admin,
        { ...edit, scope: { type: 'region', id: 'US' }, expectedVersion: 'v1' },
        'admin',
      );
      expect(regional.statusCode, regional.body).toBe(200);
      expect(regional.json().scope.id).toBe('US');
      expect((await snapshot()).pins).toHaveLength(1);
      const disabled = await call('PUT', admin, edit, 'admin');
      expect(disabled.statusCode, disabled.body).toBe(200);
      expect((await call('PUT', admin, edit, 'admin')).statusCode).toBe(409);
      expect((await start()).statusCode).toBe(403);
      expect(
        (
          await call(
            'PUT',
            admin,
            {
              ...edit,
              expectedVersion: disabled.json().version,
              values: { ...edit.values, enabled: true },
            },
            'admin',
          )
        ).statusCode,
      ).toBe(200);
      expect((await write(active, 1)).statusCode).toBe(409);
      expect((await snapshot()).pins).toEqual([]);
      // Groups returns UUIDs in lowercase. An uppercase admin edit must stop
      // existing shares and prevent a new one even when global sharing is on.
      const org = 'abcdef12-3456-4789-abcd-123456789abc';
      await db.query('UPDATE groups SET organization_id=$1 WHERE id=$2', [
        org,
        gid,
      ]);
      const live = await start();
      expect(live.statusCode).toBe(201);
      const orgEdit = {
        ...edit,
        scope: { type: 'organization', id: org.toUpperCase() },
        expectedVersion: (await call('GET', admin + '?scopeType=organization&scopeId=' + org, undefined, 'admin')).json().version,
      };
      const saved = await call('PUT', admin, orgEdit, 'admin');
      expect(saved.statusCode, saved.body).toBe(200);
      for (const id of [org, org.toUpperCase()]) {
        const read = await call(
          'GET',
          admin + '?scopeType=organization&scopeId=' + id,
          undefined,
          'admin',
        );
        expect(read.statusCode, read.body).toBe(200);
        expect(read.json()).toEqual({
          scope: { type: 'organization', id: org },
          version: saved.json().version,
          values: edit.values,
        });
      }
      expect((await start()).statusCode).toBe(403);
      const lowerEdit = {
        ...orgEdit,
        scope: { type: 'organization', id: org },
      };
      expect((await call('PUT', admin, lowerEdit, 'admin')).statusCode).toBe(
        409,
      );
      const enabled = await call(
        'PUT',
        admin,
        {
          ...lowerEdit,
          expectedVersion: saved.json().version,
          values: { ...edit.values, enabled: true },
        },
        'admin',
      );
      expect(enabled.statusCode).toBe(200);
      expect((await write('/shares/' + live.json().id, 1)).statusCode).toBe(
        409,
      );
      const revoked = '/shares/' + (await start()).json().id;
      await db.query(
        "UPDATE memberships SET status='removed' WHERE role='owner'",
      );
      expect((await write(revoked, 1)).statusCode).toBe(403);
      expect(
        (await db.query('SELECT * FROM location_shares WHERE NOT stopped'))
          .rowCount,
      ).toBe(0);
    } finally {
      await app.close();
      server.forceShutdown();
      await db.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await db.end();
      vi.unstubAllEnvs();
    }
  },
  20000,
);
