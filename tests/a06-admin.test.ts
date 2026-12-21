import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { testTokens } from './helpers/identity-fixtures.js';
import { PublicAdminVerifier, permits, validGrant, type AdminActor } from '../packages/member-auth/admin.js';
import { PublicActorVerifier } from '../packages/member-auth/server.js';

afterEach(() => vi.useRealTimers());

describe('A06 admin credential boundaries', () => {
  it('separates member/admin credentials and expires elevation after five minutes', async () => {
    vi.useFakeTimers();
    const { tokens, configuration } = await testTokens();
    const identity = { accountId: randomUUID(), sessionId: randomUUID(), email: 'admin@example.test' };
    const verifier = new PublicAdminVerifier(configuration);
    const member = await tokens.issue(identity);
    const elevated = await tokens.issueAdmin(identity, [{ domain: 'location', type: 'region', id: 'IN' }]);
    expect((await verifier.verify(elevated)).userId).toBe(identity.accountId);
    await expect(verifier.verify(member)).rejects.toMatchObject({ status: 403 });
    await expect(new PublicActorVerifier(configuration).verify(elevated)).rejects.toMatchObject({ status: 401 });
    vi.advanceTimersByTime(300_001);
    await expect(verifier.verify(elevated)).rejects.toMatchObject({ status: 403 });
  });

  it('requires exact scope/domain authority; regional authority cannot grant organization access', () => {
    const id = randomUUID();
    const actor: AdminActor = { userId: randomUUID(), sessionId: randomUUID(), expiresAt: Date.now() + 1000,
      grants: [{ domain: 'location', type: 'region', id: 'IN' }, { domain: 'location', type: 'organization', id }] };
    expect(permits(actor, 'location', { type: 'region', id: 'IN' })).toBe(true);
    expect(permits(actor, 'location', { type: 'region', id: 'US' })).toBe(false);
    expect(permits(actor, 'location', { type: 'global' })).toBe(false);
    expect(permits(actor, 'groups', { type: 'region', id: 'IN' })).toBe(false);
    expect(permits(actor, 'location', { type: 'organization', id: id.toUpperCase() })).toBe(true);
    expect(permits(actor, 'location', { type: 'organization', id: randomUUID() })).toBe(false);
    expect(validGrant({ domain: 'location', type: 'global', id: 'IN' })).toBe(false);
    expect(validGrant({ domain: 'location', type: 'region', id: 'IN', role: 'admin' })).toBe(false);
  });
});
