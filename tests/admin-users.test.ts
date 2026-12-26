import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { permits, validGrant } from '../packages/member-auth/admin.js';
import { testTokens } from './helpers/identity-fixtures.js';

describe('Identity user administration', () => {
  it('routes only the two user operations to Identity among moderation endpoints', () => {
    const spec = JSON.parse(readFileSync('docs v2/openapi.json', 'utf8'));
    const routed = [];
    for (const [path, operations] of Object.entries(spec.paths)) {
      if (!/^\/admin\/(users|reports|groups|audit)(\/|$)/.test(path)) continue;
      for (const operation of Object.values(operations as Record<string, {
        operationId: string; 'x-upstream-port': number;
      }>)) {
        if (operation['x-upstream-port'] === 8101) routed.push(operation.operationId);
        else if (['listAdminGroups', 'moderateGroup'].includes(operation.operationId)) {
          expect(operation['x-upstream-port']).toBe(8102);
        } else {
          expect(operation['x-upstream-port']).toBe(8111);
        }
      }
    }
    expect(routed.sort()).toEqual(['listAdminUsers', 'moderateUser']);
  });

  it.each(['users.read', 'users.moderate'] as const)('validates %s independently of policy grants', async domain => {
    const { tokens } = await testTokens();
    const identity = { accountId: randomUUID(), sessionId: randomUUID(), email: 'test@example.test' };
    expect(validGrant({ domain, type: 'global' })).toBe(true);
    expect(validGrant({ domain, type: 'region', id: 'in' })).toBe(false);
    expect(validGrant({ domain, type: 'region', id: 'IN', extra: true })).toBe(false);
    const invalid = await tokens.issueAdmin(identity, [{ domain, type: 'organization', id: randomUUID() }]);
    await expect(tokens.verifyAdmin(invalid)).rejects.toMatchObject({ status: 403 });
    const actor = await tokens.verifyAdmin(await tokens.issueAdmin(identity, [{ domain, type: 'region', id: 'IN' }]));
    const scope = { type: 'region' as const, id: 'IN' };
    expect(permits(actor, domain, scope)).toBe(true);
    expect(permits(actor, domain, { type: 'region', id: 'US' })).toBe(false);
    expect(permits(actor, 'identity', scope)).toBe(false);
    expect(permits(actor, domain === 'users.read' ? 'users.moderate' : 'users.read', scope)).toBe(false);
  });
});
