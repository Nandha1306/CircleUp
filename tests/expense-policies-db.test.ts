import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrateExpenses } from '../services/expenses/src/migrate.js';
import {
  parseScope, parseUpdate, readPolicy, resolvePolicy, updatePolicy,
  type PolicyUpdate, type Scope,
} from '../services/expenses/src/policies.js';

const url = process.env.EXPENSES_TEST_URL ?? process.env.GROUPS_TEST_URL;
const actor = 'aaaaaaaa-0000-4000-8000-000000000001';
const organization = 'bbbbbbbb-0000-4000-8000-000000000002';
const global: Scope = { type: 'global' };
const region: Scope = { type: 'region', id: 'US' };
const org: Scope = { type: 'organization', id: organization };
const base: PolicyUpdate = {
  scope: global, expectedVersion: 'v42', values: { enabled: true }, reason: 'Synthetic test',
};

describe('expense policy validation', () => {
  it('normalizes identifiers and rejects invalid or additional fields', () => {
    expect(parseScope({ type: 'organization', id: organization.toUpperCase() })).toEqual(org);
    for (const scope of [
      { type: 'global', id: '' }, { type: 'region', id: 'us' },
      { type: 'region', id: 'US\n' }, { type: 'organization', id: 'bad' },
      { type: 'region', id: 'US', extra: true }, null,
    ]) expect(() => parseScope(scope)).toThrow();
    expect(parseUpdate({ ...base, reason: '  Synthetic test  ' })).toEqual(base);
    for (const value of [
      { ...base, expectedVersion: 'v0' }, { ...base, expectedVersion: 'v2147483648' },
      { ...base, expectedVersion: 'v01' }, { ...base, expectedVersion: 'v42\n' },
      { ...base, reason: ' ' }, { ...base, reason: 'x'.repeat(401) },
      { ...base, values: { enabled: true, extra: 1 } },
      { ...base, values: { enabled: 'true' } }, { ...base, extra: true },
    ]) expect(() => parseUpdate(value)).toThrow();
  });
});

describe.skipIf(!url)('expense policy PostgreSQL', () => {
  const schema = 'expense_policy_test_' + randomUUID().replaceAll('-', '');
  let admin: pg.Pool;
  let pool: pg.Pool;

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}`, max: 10 });
    // Simulate an existing installation that already ran migrations 001–003.
    await pool.query('CREATE TABLE expense_migrations (name text PRIMARY KEY)');
    for (const file of ['001_expenses.sql', '002_settlements.sql', '003_settlement_history.sql']) {
      const sql = await readFile(new URL('../services/expenses/migrations/' + file, import.meta.url), 'utf8');
      await pool.query(sql);
      await pool.query('INSERT INTO expense_migrations(name) VALUES ($1)', [file]);
    }
    await pool.query('UPDATE expense_policy SET enabled=false,revision=42');
    await migrateExpenses(pool);
    await migrateExpenses(pool);
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE expense_policy_overrides,expense_policy_audit,expense_policy_receipts,expense_event_outbox');
    await pool.query('UPDATE expense_policy SET enabled=false,revision=42');
    await pool.query("SELECT setval('expense_policy_revision_seq',42,true)");
  });

  afterAll(async () => {
    await pool?.end();
    if (admin) {
      try { await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); }
      finally { await admin.end(); }
    }
  });

  function write(input: PolicyUpdate, key = randomUUID(), conditional = false) {
    return updatePolicy(pool, { actorId: actor, key, input, requestId: 'test-request', conditional });
  }

  async function effective(regionId?: string, organizationId?: string) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await resolvePolicy(client, { region: regionId, organizationId });
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }

  it('adopts the existing global setting and revision and runs migrations once', async () => {
    const result = await readPolicy(pool, global);
    expect(result).toEqual({ scope: global, version: 'v42', values: { enabled: false } });
    const migrations = await pool.query("SELECT count(*) FROM expense_migrations WHERE name='004_policies.sql'");
    expect(Number(migrations.rows[0].count)).toBe(1);
    expect(await write(base)).toMatchObject({ version: 'v43', values: { enabled: true } });
  });

  it('resolves organization before region before global, and does not guess an organization region for admin reads', async () => {
    await write({ ...base, scope: region });
    expect(await effective('US', organization)).toEqual({ enabled: true, version: 'v43' });
    expect(await readPolicy(pool, org)).toEqual({ scope: org, version: 'v42', values: { enabled: false } });
    await write({ ...base, scope: org, values: { enabled: false } });
    expect(await effective('US', organization)).toEqual({ enabled: false, version: 'v44' });
    expect(await effective('US')).toEqual({ enabled: true, version: 'v43' });
    expect(await effective('IN')).toEqual({ enabled: false, version: 'v42' });
    await write({ ...base, values: { enabled: true } });
    expect(await effective('US', organization)).toEqual({ enabled: false, version: 'v45' });
    // Legacy SQL fixture edits remain visible through the global source of truth.
    await pool.query('UPDATE expense_policy SET enabled=false');
    expect(await effective('IN')).toEqual({ enabled: false, version: 'v45' });
  });

  it('replays normalized requests before checking versions and rejects changed payloads', async () => {
    const key = randomUUID();
    const input = { ...base, scope: { type: 'organization', id: organization.toUpperCase() } as Scope };
    const first = await write(input, key);
    await write({ ...base, expectedVersion: 'v42' });
    const replay = await write({ ...base, scope: org, reason: '  Synthetic test  ' }, key);
    expect(replay).toEqual(first);
    await expect(write({ ...base, scope: org, values: { enabled: false } }, key))
      .rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_CONFLICT' });
    const { rows } = await pool.query('SELECT count(*) FROM expense_policy_audit');
    expect(Number(rows[0].count)).toBe(2);
  });

  it('rejects stale versions and serializes concurrent edits', async () => {
    const results = await Promise.allSettled([write(base), write(base)]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find(result => result.status === 'rejected')).toMatchObject({
      reason: { status: 409, code: 'VERSION_CONFLICT' },
    });
    await expect(write(base, randomUUID(), true)).rejects.toMatchObject({ status: 412 });
    const { rows } = await pool.query('SELECT count(*) FROM expense_policy_audit');
    expect(Number(rows[0].count)).toBe(1);
  });

  it('writes private audit, receipt and event in the same transaction', async () => {
    await pool.query(`CREATE FUNCTION reject_policy_event() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic failure'; END $$`);
    await pool.query('CREATE TRIGGER reject_policy_event BEFORE INSERT ON expense_event_outbox FOR EACH ROW EXECUTE FUNCTION reject_policy_event()');
    try {
      await expect(write(base)).rejects.toThrow('synthetic failure');
      expect(await readPolicy(pool, global)).toEqual({ scope: global, version: 'v42', values: { enabled: false } });
      for (const table of ['expense_policy_audit', 'expense_policy_receipts', 'expense_event_outbox']) {
        const { rows } = await pool.query(`SELECT count(*) FROM ${table}`);
        expect(Number(rows[0].count)).toBe(0);
      }
    } finally {
      await pool.query('DROP TRIGGER reject_policy_event ON expense_event_outbox');
      await pool.query('DROP FUNCTION reject_policy_event()');
    }
    const result = await write(base);
    const { rows: [audit] } = await pool.query('SELECT * FROM expense_policy_audit');
    const { rows: [outbox] } = await pool.query('SELECT payload FROM expense_event_outbox');
    expect(audit).toMatchObject({
      actor_id: actor, reason: base.reason, request_id: 'test-request',
      before_values: { version: 'v42', values: { enabled: false } }, after_values: result,
    });
    expect(outbox.payload).toMatchObject({
      type: 'policy.changed', source: 'expenses', version: 1, subject: audit.policy_id,
      data: { policyId: audit.policy_id, revision: Number(result.version.slice(1)), scope: global },
    });
    expect(JSON.stringify(outbox.payload)).not.toContain(base.reason);
    expect(JSON.stringify(outbox.payload)).not.toContain(actor);
    expect((await pool.query('SELECT * FROM expense_policy_receipts')).rowCount).toBe(1);
  });

  it('holds the policy edit until a member transaction releases its shared lock', async () => {
    const member = await pool.connect();
    try {
      await member.query('BEGIN');
      const { rows: [pid] } = await member.query('SELECT pg_backend_pid() AS pid');
      expect(await resolvePolicy(member)).toEqual({ enabled: false, version: 'v42' });
      const edit = write(base);
      let blocked = false;
      for (let i = 0; i < 100; i++) {
        const { rows } = await pool.query(
          'SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))', [pid.pid],
        );
        if (rows.length) { blocked = true; break; }
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      expect(blocked).toBe(true);
      await member.query('COMMIT');
      expect(await edit).toMatchObject({ values: { enabled: true } });
    } finally {
      await member.query('ROLLBACK');
      member.release();
    }
  });
});
