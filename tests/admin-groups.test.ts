import { expect, test } from 'vitest';
import Fastify from 'fastify';
import { permits, validGrant, type AdminActor } from '../packages/member-auth/admin.js';
import {
  AdminGroupError,
  listAdminGroups,
  moderateAdminGroup,
  registerAdminGroupRoutes,
} from '../services/groups/src/admin-groups.js';
import type pg from 'pg';

const actorId = '00000000-0000-4000-8000-000000000001';
const groupId = '00000000-0000-4000-8000-000000000004';

function makeActor(grants: AdminActor['grants']): AdminActor {
  return {
    userId: actorId,
    sessionId: '00000000-0000-4000-8000-000000000002',
    expiresAt: Date.now() + 60_000,
    grants,
  };
}

test('validGrant accepts global and regional groups.read/groups.moderate and rejects organization scope', () => {
  expect(validGrant({ domain: 'groups.read', type: 'global' })).toBe(true);
  expect(validGrant({ domain: 'groups.moderate', type: 'region', id: 'IN' })).toBe(true);
  expect(
    validGrant({
      domain: 'groups.read',
      type: 'organization',
      id: '00000000-0000-4000-8000-000000000009',
    }),
  ).toBe(false);
  expect(
    validGrant({
      domain: 'groups.moderate',
      type: 'organization',
      id: '00000000-0000-4000-8000-000000000009',
    }),
  ).toBe(false);
});

test('permits enforces dedicated groups.read/groups.moderate vs groups policy grant', () => {
  const policyOnly = makeActor([{ domain: 'groups', type: 'global' }]);
  expect(permits(policyOnly, 'groups.read', { type: 'region', id: 'IN' })).toBe(false);
  expect(permits(policyOnly, 'groups.moderate', { type: 'region', id: 'IN' })).toBe(false);

  const regionalReader = makeActor([{ domain: 'groups.read', type: 'region', id: 'IN' }]);
  expect(permits(regionalReader, 'groups.read', { type: 'region', id: 'IN' })).toBe(true);
  expect(permits(regionalReader, 'groups.read', { type: 'region', id: 'US' })).toBe(false);
  expect(permits(regionalReader, 'groups.moderate', { type: 'region', id: 'IN' })).toBe(false);
});

test('listAdminGroups rejects policy-only admin before querying DB', async () => {
  const dummyPool = {} as pg.Pool;
  const policyOnly = makeActor([{ domain: 'groups', type: 'global' }]);

  await expect(listAdminGroups(dummyPool, policyOnly)).rejects.toThrow(AdminGroupError);
});

test('moderateAdminGroup validates groupId, idempotencyKey, action, and reason', async () => {
  const dummyPool = {} as pg.Pool;
  const moderator = makeActor([{ domain: 'groups.moderate', type: 'global' }]);

  await expect(
    moderateAdminGroup(dummyPool, moderator, {
      groupId: 'not-a-uuid',
      idempotencyKey: 'k1',
      action: 'disable',
      reason: 'Policy',
    }),
  ).rejects.toThrow(AdminGroupError);

  await expect(
    moderateAdminGroup(dummyPool, moderator, {
      groupId,
      idempotencyKey: '   ',
      action: 'disable',
      reason: 'Policy',
    }),
  ).rejects.toThrow(AdminGroupError);

  await expect(
    moderateAdminGroup(dummyPool, moderator, {
      groupId,
      idempotencyKey: 'k1',
      action: 'archive',
      reason: 'Policy',
    }),
  ).rejects.toThrow(AdminGroupError);

  await expect(
    moderateAdminGroup(dummyPool, moderator, {
      groupId,
      idempotencyKey: 'k1',
      action: 'disable',
      reason: '   ',
    }),
  ).rejects.toThrow(AdminGroupError);
});

test('HTTP routes reject missing/invalid tokens, member tokens, revoked sessions, and insufficient grants', async () => {
  const app = Fastify();
  const dummyPool = {} as pg.Pool;

  registerAdminGroupRoutes(app, {
    pool: dummyPool,
    verifier: {
      async verify(token: string) {
        if (token === 'revoked') throw new AdminGroupError(403, 'INVALID_SESSION', 'Session revoked');
        if (token === 'member') throw new AdminGroupError(403, 'ADMIN_REQUIRED', 'Admin required');
        if (token === 'policy-only') return makeActor([{ domain: 'groups', type: 'global' }]);
        if (token === 'read-only') return makeActor([{ domain: 'groups.read', type: 'global' }]);
        throw new AdminGroupError(403, 'ADMIN_REQUIRED', 'Invalid token');
      },
    },
  });

  // Missing token -> 401
  const missing = await app.inject({ method: 'GET', url: '/v1/admin/groups' });
  expect(missing.statusCode).toBe(401);
  expect(missing.headers['cache-control']).toBe('no-store');

  const missingModeration = await app.inject({
    method: 'POST',
    url: `/v1/admin/groups/${groupId}/moderation`,
    payload: { action: 'disable', reason: 'Test' },
  });
  expect(missingModeration.statusCode).toBe(401);
  expect(missingModeration.headers['cache-control']).toBe('no-store');

  // Invalid token -> 403
  const invalid = await app.inject({
    method: 'GET',
    url: '/v1/admin/groups',
    headers: { authorization: 'Bearer bad-token' },
  });
  expect(invalid.statusCode).toBe(403);

  // Member token -> 403
  const member = await app.inject({
    method: 'GET',
    url: '/v1/admin/groups',
    headers: { authorization: 'Bearer member' },
  });
  expect(member.statusCode).toBe(403);

  // Revoked admin session -> 403
  const revoked = await app.inject({
    method: 'GET',
    url: '/v1/admin/groups',
    headers: { authorization: 'Bearer revoked' },
  });
  expect(revoked.statusCode).toBe(403);

  // Policy-only admin -> 403
  const policyOnly = await app.inject({
    method: 'GET',
    url: '/v1/admin/groups',
    headers: { authorization: 'Bearer policy-only' },
  });
  expect(policyOnly.statusCode).toBe(403);

  await app.close();
});
