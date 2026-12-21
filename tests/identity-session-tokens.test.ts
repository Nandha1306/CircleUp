import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AccessTokens } from '../services/identity/src/sessions/tokens.js';
import { testTokens } from './helpers/identity-fixtures.js';

describe('Identity access-token contract', () => {
  it('signs and verifies account/contact/session claims without DOB or admin privileges', async () => {
    const { tokens } = await testTokens();
    const identity = { accountId: randomUUID(), sessionId: randomUUID(), email: 'ana@example.test' };
    const token = await tokens.issue(identity);

    expect(await tokens.verify(token)).toEqual(identity);
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    expect(payload).toMatchObject({ sub: identity.accountId, sid: identity.sessionId, email_verified: true });
    expect(payload).not.toHaveProperty('dateOfBirth');
    expect(payload).not.toHaveProperty('age');
    expect(payload).not.toHaveProperty('role');
  });

  it('expires exactly at its deadline using the trusted clock', async () => {
    let now = Date.parse('2026-12-20T00:00:00Z');
    const { tokens } = await testTokens(() => now);
    const token = await tokens.issue({ accountId: randomUUID(), sessionId: randomUUID(), email: 'ana@example.test' });
    now += 900_000;
    await expect(tokens.verify(token)).rejects.toThrow();
  });

  it('rejects wrong issuer, audience, key label and untrusted signatures', async () => {
    const { tokens, configuration } = await testTokens();
    const token = await tokens.issue({ accountId: randomUUID(), sessionId: randomUUID(), email: 'ana@example.test' });

    for (const override of [{ issuer: 'other' }, { audience: 'other' }, { keyId: 'other' }]) {
      await expect(new AccessTokens({ ...configuration, ...override }).verify(token)).rejects.toThrow();
    }
    const other = await testTokens();
    await expect(other.tokens.verify(token)).rejects.toThrow();
    await expect(tokens.verify('local-identity-fixture-not-a-jwt')).rejects.toThrow();
  });
});
