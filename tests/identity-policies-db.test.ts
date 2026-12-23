import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIdentityPool } from '../services/identity/src/registration/database.js';
import { migrateIdentity } from '../services/identity/src/registration/migrate.js';
import { IdentityPolicies, parseScope, parseUpdate } from '../services/identity/src/policies.js';

describe.skipIf(process.env.IDENTITY_DB_TEST !== '1')('Identity scoped policies', () => {
  const id = randomUUID();
  const actor = randomUUID();
  const scope = { type: 'organization' as const, id };
  let pool: ReturnType<typeof createIdentityPool>;
  let policies: IdentityPolicies;
  beforeAll(async () => {
    pool = createIdentityPool();
    await migrateIdentity(pool);
    policies = new IdentityPolicies(pool);
  });
  afterAll(async () => {
    if (!pool) return;
    try {
      await pool.query('DELETE FROM identity.policy_receipts WHERE actor_id=$1', [actor]);
      await pool.query("DELETE FROM identity.policy_outbox WHERE payload->>'subject' IN (SELECT id::text FROM identity.policies WHERE scope_type='organization' AND scope_id=$1)", [id]);
      await pool.query("DELETE FROM identity.policy_history WHERE scope_type='organization' AND scope_id=$1", [id]);
      await pool.query("DELETE FROM identity.policies WHERE scope_type='organization' AND scope_id=$1", [id]);
    } finally { await pool.end(); }
  });

  it('validates scope and ranges before writing', () => {
    expect(() => parseScope({ type: 'region', id: 'in' })).toThrow();
    expect(() => parseUpdate({ scope, expectedVersion: 'v1', reason: 'test',
      values: { registrationAgeMin: 30, registrationAgeMax: 20 } })).toThrow();
  });

  it('guards concurrent edits, records history and restores into a new version', async () => {
    const initial = await policies.read(scope);
    const input = { scope, expectedVersion: initial.version,
      values: { registrationAgeMin: 21, registrationAgeMax: 80 }, reason: 'Test change' };
    const key = randomUUID();
    const changed = await policies.update(actor, key, input, 'test');
    expect(await policies.update(actor, key, input, 'test')).toEqual(changed);
    await expect(policies.update(actor, randomUUID(), input, 'test', undefined, true))
      .rejects.toMatchObject({ status: 412 });
    const second = await policies.update(actor, randomUUID(), {
      ...input, expectedVersion: changed.version, values: { registrationAgeMin: 22, registrationAgeMax: 81 },
    }, 'test');
    const restored = await policies.rollback(actor, randomUUID(), scope, changed.version.slice(1),
      second.version, 'Restore', 'test');
    expect(restored.values).toEqual(changed.values);
    expect(Number(restored.version.slice(1))).toBe(Number(second.version.slice(1)) + 1);
    expect(await policies.history(scope)).toHaveLength(3);
    const competing = await Promise.allSettled([1, 2].map(() =>
      policies.update(actor, randomUUID(), { ...input, expectedVersion: restored.version }, 'race')));
    expect(competing.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(competing.filter(result => result.status === 'rejected')).toHaveLength(1);
    expect(await policies.history(scope)).toHaveLength(4);
    expect(await policies.resolve('IN', id)).toMatchObject({ ageMin: 21, ageMax: 80 });
    await expect(policies.update(actor, key, { ...input, reason: 'Changed request' }, 'test'))
      .rejects.toMatchObject({ status: 409 });
  });
});
