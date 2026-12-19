import { it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import * as grpc from '@grpc/grpc-js';
import { createService } from '../../../packages/server/index.js';
import { register } from './routes.js';
import { getPool } from './db.js';
import { membershipService, startMembership } from './membership.js';

it.skipIf(!process.env.GROUPS_TEST_URL)(
  'tests readiness, access, invitations, concurrent joins, RPC and transfer on PostgreSQL',
  async () => {
    const schema = 'test_' + randomUUID().replaceAll('-', '');
    const url = new URL(process.env.GROUPS_TEST_URL!);
    url.searchParams.set('options', '-c search_path=' + schema);
    vi.stubEnv('DATABASE_URL', url.href);
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    const app = createService('groups', register),
      db = getPool();
    const api = (
      user: number,
      method: 'POST' | 'GET' | 'DELETE' | 'PUT',
      path: string,
      payload?: object,
      token = '',
    ) =>
      app.inject({
        method,
        url: '/v1/' + path,
        headers: {
          authorization: 'Bearer local-' + user,
          'invite-token': token,
        },
        payload,
      });
    try {
      await db.query('CREATE SCHEMA ' + schema);
      expect((await app.inject('/readyz')).statusCode).toBe(503);
      for (const file of [
        '001_group_foundation',
        '002_invites',
        '003_policy_version',
      ])
        await db.query(
          readFileSync('services/groups/migrations/' + file + '.sql', 'utf8'),
        );
      expect((await app.inject('/readyz')).statusCode).toBe(200);
      expect((await app.inject('/v1/groups')).statusCode).toBe(401);
      const update = (max_size: number) =>
        api(1, 'PUT', 'admin/policies/groups', {
          scope: { type: 'global' },
          expectedVersion: 'v1',
          reason: 'Exercise final seat',
          values: {
            groupMin: 2,
            groupMax: max_size,
            joinAgeMin: 18,
            joinAgeMax: 90,
          },
        });
      expect((await update(1)).statusCode).toBe(400);
      expect((await update(2)).statusCode).toBe(200);
      expect((await update(3)).statusCode).toBe(409);
      expect(
        (await api(1, 'GET', 'admin/policies/groups?scopeType=global')).json(),
      ).toMatchObject({ version: 'v2', values: { groupMax: 2 } });
      expect(
        (await api(2, 'GET', 'admin/policies/groups?scopeType=global'))
          .statusCode,
      ).toBe(403);
      const group = (await api(1, 'POST', 'groups', { name: 'Trip' })).json();
      expect(group.id).toBeTruthy();
      const path = 'groups/' + group.id;
      expect((await api(2, 'GET', path + '/members')).statusCode).toBe(404);
      const invite = async (body: object = { channel: 'link' }) =>
        (await api(1, 'POST', path + '/invites', body))
          .json()
          .link.split('#')[1];
      const join = (n: number, t: string) =>
        api(n, 'POST', 'groups/invites/response', { decision: 'accept' }, t);
      const declined = await invite();
      expect(
        (
          await api(2, 'GET', 'groups/invites/preview', undefined, declined)
        ).json().groupName,
      ).toBe('Trip');
      expect(
        (
          await api(
            2,
            'POST',
            'groups/invites/response',
            { decision: 'decline' },
            declined,
          )
        ).statusCode,
      ).toBe(204);
      expect((await join(2, declined)).statusCode).toBe(409);
      const old = await invite();
      await db.query(
        "UPDATE group_invites SET expires_at=now()-interval '1 hour'",
      );
      expect((await join(2, old)).statusCode).toBe(404);
      expect((await join(4, await invite())).statusCode).toBe(403);
      const email = await invite({
        channel: 'email',
        email: 'user2@example.test',
      });
      const phone = await invite({ channel: 'phone', phone: '+12025550103' });
      expect((await join(3, email)).statusCode).toBe(403);
      expect((await join(2, phone)).statusCode).toBe(403);
      const results = await Promise.all([join(2, email), join(3, phone)]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([204, 409]);
      const winner = results[0].statusCode === 204 ? 2 : 3;
      expect(
        (await join(winner, winner === 2 ? email : phone)).statusCode,
      ).toBe(204);
      const members = (await api(1, 'GET', path + '/members')).json().items;
      expect(members).toHaveLength(2);
      const newOwnerId = members.find(
        (m: { role: string }) => m.role === 'member',
      ).userId;
      const { server, port } = await startMembership(0);
      const Client = grpc.makeGenericClientConstructor(
        membershipService(),
        'MembershipService',
      );
      const client = new Client(
        '127.0.0.1:' + port,
        grpc.credentials.createInsecure(),
      );
      try {
        const result = await new Promise((resolve, reject) =>
          client.CheckMembership(
            { groupId: group.id, userId: newOwnerId },
            (err: Error | null, value: unknown) =>
              err ? reject(err) : resolve(value),
          ),
        );
        expect(result).toMatchObject({
          active: true,
          role: 1,
          groupFeaturesAvailable: true,
        });
      } finally {
        client.close();
        server.forceShutdown();
      }
      expect((await api(1, 'DELETE', path + '/membership')).statusCode).toBe(
        409,
      );
      expect(
        (await api(1, 'PUT', path + '/owner', { newOwnerId })).statusCode,
      ).toBe(200);
      expect((await api(1, 'DELETE', path + '/membership')).statusCode).toBe(
        204,
      );
      expect((await api(1, 'GET', path)).statusCode).toBe(404);
      const next = (
        await api(winner, 'POST', path + '/invites', { channel: 'link' })
      )
        .json()
        .link.split('#')[1];
      expect((await join(1, next)).statusCode).toBe(204);
      expect(
        (await api(winner, 'DELETE', path + '/members/' + group.ownerId))
          .statusCode,
      ).toBe(204);
      expect((await api(1, 'GET', path + '/members')).statusCode).toBe(404);
    } finally {
      await app.close();
      await db.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await db.end();
      vi.unstubAllEnvs();
    }
  },
  20000,
);
