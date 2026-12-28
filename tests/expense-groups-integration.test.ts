import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as grpc from '@grpc/grpc-js';
import Fastify from 'fastify';
import { exportSPKI, generateKeyPair } from 'jose';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccessTokens } from '../services/identity/src/sessions/tokens.js';
import { EligibilityService } from '../services/identity/src/eligibility/service.js';
import { startEligibility } from '../services/identity/src/eligibility/server.js';
import { migrateExpenses } from '../services/expenses/src/migrate.js';
import { register } from '../services/expenses/src/routes.js';
import { updatePolicy } from '../services/expenses/src/policies.js';
import { testCertificates } from './helpers/identity-fixtures.js';

const database = process.env.EXPENSES_TEST_URL ?? process.env.GROUPS_TEST_URL;
const groupId = randomUUID();
const otherGroup = randomUUID();
const payer = { accountId: 'aaaaaaaa-0000-4000-8000-000000000001', sessionId: randomUUID(), email: 'payer@example.test' };
const sender = { accountId: 'bbbbbbbb-0000-4000-8000-000000000002', sessionId: randomUUID(), email: 'sender@example.test' };
const third = { accountId: 'cccccccc-0000-4000-8000-000000000003', sessionId: randomUUID(), email: 'third@example.test' };
const outsider = { accountId: randomUUID(), sessionId: randomUUID(), email: 'outsider@example.test' };
const input = {
  description: 'Shared lunch', payerId: payer.accountId, totalMinor: '1001',
  split: { mode: 'equal', userIds: [sender.accountId, payer.accountId] },
};

describe.skipIf(!database)('Expenses with the real Groups membership RPC', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const groupsSchema = 'groups_currency_' + suffix;
  const expensesSchema = 'expenses_currency_' + suffix;
  let admin: pg.Pool;
  let groups: pg.Pool;
  let expenses: pg.Pool;
  let app: ReturnType<typeof Fastify>;
  let identity: Awaited<ReturnType<typeof startEligibility>>;
  let membership: Awaited<ReturnType<typeof import('../services/groups/src/membership.js')['startMembership']>>;
  let tokens: AccessTokens;
  let serverCredentials: grpc.ServerCredentials;

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: database });
    await admin.query('CREATE SCHEMA ' + groupsSchema);
    await admin.query('CREATE SCHEMA ' + expensesSchema);
    const groupsUrl = new URL(database!);
    groupsUrl.searchParams.set('options', '-c search_path=' + groupsSchema);
    vi.stubEnv('DATABASE_URL', groupsUrl.href);
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    const { getPool } = await import('../services/groups/src/db.js');
    groups = getPool();
    expenses = new pg.Pool({ connectionString: database, options: '-c search_path=' + expensesSchema });
    const folder = 'services/groups/migrations/';
    for (const file of readdirSync(folder).filter(name => name.endsWith('.sql')).sort()) {
      await groups.query(readFileSync(folder + file, 'utf8'));
    }
    await migrateExpenses(expenses);

    const certificates = testCertificates();
    mkdirSync(resolve('.tmp'), { recursive: true });
    const directory = mkdtempSync(resolve('.tmp/expense-groups-'));
    const serverDirectory = join(directory, 'server');
    const clientDirectory = join(directory, 'client');
    mkdirSync(serverDirectory);
    mkdirSync(clientDirectory);
    for (const [target, source] of [['ca.pem', 'ca.pem'], ['key.pem', 'server-key.pem'], ['cert.pem', 'server.pem']]) {
      writeFileSync(join(serverDirectory, target), certificates.read(source));
    }
    for (const [target, source] of [['ca.pem', 'ca.pem'], ['key.pem', 'groups-key.pem'], ['cert.pem', 'groups.pem']]) {
      writeFileSync(join(clientDirectory, target), certificates.read(source));
    }
    vi.stubEnv('GROUPS_MEMBERSHIP_TLS_DIR', serverDirectory);
    vi.stubEnv(
      'GROUPS_MEMBERSHIP_CHECK_CLIENT_FINGERPRINTS',
      certificates.groupsFingerprint,
    );
    vi.stubEnv('EXPENSES_GROUPS_TLS_DIR', clientDirectory);
    const { startMembership } = await import('../services/groups/src/membership.js');
    membership = await startMembership(0);
    vi.stubEnv('EXPENSES_GROUPS_TARGET', 'localhost:' + membership.port);

    serverCredentials = grpc.ServerCredentials.createSsl(certificates.read('ca.pem'), [{
      private_key: certificates.read('server-key.pem'), cert_chain: certificates.read('server.pem'),
    }], true);
    identity = await startEligibility(new EligibilityService({ findBirthDate: async () => '2000-01-01', findRegion: async () => 'IN' }), {
      host: '127.0.0.1', port: 0, allowedClientFingerprint: certificates.groupsFingerprint,
      credentials: serverCredentials,
      // Session decisions are synthetic. The RPC and TLS transport are real.
      sessions: { active: async (userId, sessionId) =>
        [payer, sender, third, outsider].some(person => person.accountId === userId && person.sessionId === sessionId) },
    });
    const keys = await generateKeyPair('ES256', { extractable: true });
    const configuration = { ...keys, issuer: 'expense-test', audience: 'expense-api', keyId: randomUUID() };
    tokens = new AccessTokens(configuration);
    const publicKey = join(directory, 'public.pem');
    writeFileSync(publicKey, await exportSPKI(keys.publicKey));
    vi.stubEnv('MEMBER_JWT_PUBLIC_KEY_FILE', publicKey);
    vi.stubEnv('MEMBER_JWT_ISSUER', configuration.issuer);
    vi.stubEnv('MEMBER_JWT_AUDIENCE', configuration.audience);
    vi.stubEnv('MEMBER_JWT_KEY_ID', configuration.keyId);
    vi.stubEnv('MEMBER_IDENTITY_TARGET', 'localhost:' + identity.port);
    vi.stubEnv('MEMBER_IDENTITY_TLS_DIR', clientDirectory);
    app = Fastify();
    // Only the database is injected. Authentication and membership use the normal clients.
    register(app, { pool: expenses });
    await app.ready();
  }, 60_000);

  beforeEach(async () => {
    await groups.query("UPDATE group_scoped_policy SET settings=jsonb_set(settings,'{groupMin}','3') WHERE scope='global'");
    await expenses.query('TRUNCATE expense_parent_decision_receipts,expense_parent_payment_requests,expense_mutation_receipts, expense_payment_reminders, expense_confirmation_receipts, expense_settlements, expense_event_outbox, expense_shares, expenses, expense_ledgers');
    await expenses.query('TRUNCATE expense_policy_overrides,expense_policy_audit,expense_policy_receipts');
    await groups.query('DELETE FROM memberships');
    await groups.query('DELETE FROM groups');
    await groups.query(
      "INSERT INTO groups(id,name,region,currency) VALUES ($1,'UK ledger','IN','GBP'),($2,'Other ledger','IN','EUR')",
      [groupId, otherGroup],
    );
    for (const id of [groupId, otherGroup]) {
      for (const [person, role] of [[payer, 'owner'], [sender, 'member'], [third, 'member']] as const) {
        await groups.query('INSERT INTO memberships(group_id,user_id,role) VALUES ($1,$2,$3)', [id, person.accountId, role]);
      }
    }
  });

  afterAll(async () => {
    await app?.close();
    identity?.server.forceShutdown();
    membership?.server.forceShutdown();
    await expenses?.end();
    await groups?.end();
    if (admin) {
      try {
        await admin.query('DROP SCHEMA IF EXISTS ' + expensesSchema + ' CASCADE');
        await admin.query('DROP SCHEMA IF EXISTS ' + groupsSchema + ' CASCADE');
      } finally { await admin.end(); }
    }
    vi.unstubAllEnvs();
  });

  async function call(method: 'GET' | 'POST', path: string, person = payer, payload?: object, id = groupId) {
    return app.inject({
      method, url: '/v1/groups/' + id + '/' + path, payload,
      headers: { authorization: 'Bearer ' + await tokens.issue(person), 'idempotency-key': randomUUID() },
    });
  }

  it('creates, lists and settles a stored GBP expense through authenticated HTTP', async () => {
    const created = await call('POST', 'expenses', payer, input);
    expect(created.statusCode, created.body).toBe(201);
    expect(created.json()).toMatchObject({ currency: 'GBP', totalMinor: '1001',
      shares: [{ userId: payer.accountId, amountMinor: '501' }, { userId: sender.accountId, amountMinor: '500' }] });
    const list = await call('GET', 'expenses', sender);
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().items).toEqual([created.json()]);
    const balances = await call('GET', 'balances', sender);
    expect(balances.statusCode, balances.body).toBe(200);
    expect(balances.json()).toMatchObject({ currency: 'GBP', balances: [
      { userId: payer.accountId, netMinor: '500' }, { userId: sender.accountId, netMinor: '-500' },
    ] });
    const isolated = await call('GET', 'balances', payer, undefined, otherGroup);
    expect(isolated.statusCode, isolated.body).toBe(200);
    expect(isolated.json()).toMatchObject({ currency: 'EUR', balances: [] });
    const payment = await call('POST', 'settlements', sender, { toUserId: payer.accountId, amountMinor: '500' });
    expect(payment.statusCode, payment.body).toBe(201);
    expect(payment.json()).toMatchObject({ fromUserId: sender.accountId, status: 'pending' });
    const confirmPath = 'settlements/' + payment.json().id + '/confirm';
    const pendingHistory = await call('GET', 'settlements', payer);
    expect(pendingHistory.statusCode, pendingHistory.body).toBe(200);
    expect(pendingHistory.json()).toEqual({ items: [payment.json()] });
    expect((await call('GET', 'settlements', payer, undefined, otherGroup)).json()).toEqual({ items: [] });
    expect((await call('POST', confirmPath, sender)).statusCode).toBe(403);
    const confirmed = await call('POST', confirmPath, payer);
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    expect((await call('GET', 'settlements', payer)).json()).toEqual({ items: [confirmed.json()] });
    const settled = await call('GET', 'balances');
    expect(settled.statusCode, settled.body).toBe(200);
    expect(settled.json().balances).toEqual([
      { userId: payer.accountId, netMinor: '0' }, { userId: sender.accountId, netMinor: '0' },
    ]);
    expect((await expenses.query('SELECT currency FROM expense_ledgers')).rows).toEqual([{ currency: 'GBP' }]);
  });

  it('uses the actual Groups region when enforcing scoped expense policy', async () => {
    await updatePolicy(expenses, { actorId: payer.accountId, key: randomUUID(), requestId: 'policy-rpc-test',
      input: { scope: { type: 'region', id: 'IN' }, expectedVersion: 'v1',
        values: { enabled: false }, reason: 'Synthetic regional policy test' } });
    expect((await call('GET', 'balances')).statusCode).toBe(403);
    expect((await call('POST', 'expenses', payer, input)).statusCode).toBe(403);
    await groups.query("UPDATE groups SET region='US' WHERE id=$1", [groupId]);
    expect((await call('GET', 'balances')).statusCode).toBe(200);
    expect((await call('POST', 'expenses', payer, input)).statusCode).toBe(201);
  });

  it('enforces current membership and group state on subsequent requests', async () => {
    expect((await call('GET', 'balances', outsider)).statusCode).toBe(403);
    expect((await call('GET', 'settlements', outsider)).statusCode).toBe(403);
    await groups.query(`UPDATE group_scoped_policy SET settings=jsonb_set(settings,'{groupMin}','2') WHERE scope='global'`);
    expect((await call('GET', 'balances', payer, undefined, randomUUID())).statusCode).toBe(404);
    await groups.query("UPDATE memberships SET status='removed' WHERE group_id=$1 AND user_id=$2", [groupId, sender.accountId]);
    expect((await call('GET', 'expenses', sender)).statusCode).toBe(403);
    expect((await call('GET', 'settlements', sender)).statusCode).toBe(403);
    expect((await call('POST', 'expenses', payer, input)).statusCode).toBe(403);
    await groups.query('UPDATE groups SET is_disabled=true WHERE id=$1', [groupId]);
    expect((await call('GET', 'balances')).statusCode).toBe(403);
    await groups.query('UPDATE groups SET is_disabled=false WHERE id=$1', [groupId]);
    await groups.query("UPDATE memberships SET status='left' WHERE group_id=$1 AND user_id=$2", [groupId, third.accountId]);
    expect((await call('GET', 'balances')).statusCode).toBe(403);
    expect((await expenses.query('SELECT id FROM expenses')).rowCount).toBe(0);
  });

  it('rejects a changed stored currency after a ledger exists', async () => {
    expect((await call('POST', 'expenses', payer, input)).statusCode).toBe(201);
    // Fixture-only change verifies fresh RPC data and protects the existing ledger.
    await groups.query("UPDATE groups SET currency='EUR' WHERE id=$1", [groupId]);
    const balances = await call('GET', 'balances');
    expect(balances.statusCode, balances.body).toBe(503);
    const created = await call('POST', 'expenses', payer, input);
    expect(created.statusCode, created.body).toBe(409);
    expect((await expenses.query('SELECT id FROM expenses')).rowCount).toBe(1);
  });

  it('fails closed for an older response and an unavailable Groups RPC', async () => {
    const { membershipService } = await import('../services/groups/src/membership.js');
    const legacy = new grpc.Server();
    // An older provider omits currency from its response.
    legacy.addService(membershipService(), {
      CheckMembership: (_call: unknown, done: grpc.sendUnaryData<unknown>) =>
        done(null, { active: true, role: 1, groupFeaturesAvailable: true }),
    });
    const port = await new Promise<number>((resolvePort, reject) => legacy.bindAsync(
      '127.0.0.1:0', serverCredentials, (error, bound) => error ? reject(error) : resolvePort(bound),
    ));
    const legacyApp = Fastify();
    try {
      vi.stubEnv('EXPENSES_GROUPS_TARGET', 'localhost:' + port);
      register(legacyApp, { pool: expenses });
      await legacyApp.ready();
      const headers = { authorization: 'Bearer ' + await tokens.issue(payer), 'idempotency-key': randomUUID() };
      const base = '/v1/groups/' + groupId;
      const balances = await legacyApp.inject({ url: base + '/balances', headers });
      expect(balances.statusCode).toBe(503);
      expect(balances.json().code).toBe('GROUP_CURRENCY_UNAVAILABLE');
      const created = await legacyApp.inject({ method: 'POST', url: base + '/expenses', headers, payload: input });
      expect(created.statusCode).toBe(503);
      expect(created.json().code).toBe('GROUP_CURRENCY_UNAVAILABLE');
    } finally {
      await legacyApp.close();
      legacy.forceShutdown();
      vi.stubEnv('EXPENSES_GROUPS_TARGET', 'localhost:' + membership.port);
    }
    membership.server.forceShutdown();
    const unavailable = await call('POST', 'expenses', payer, input);
    expect(unavailable.statusCode).toBe(503);
    expect((await expenses.query('SELECT id FROM expenses')).rowCount).toBe(0);
    expect((await expenses.query('SELECT group_id FROM expense_ledgers')).rowCount).toBe(0);
  });
});
