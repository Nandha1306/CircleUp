import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as grpc from '@grpc/grpc-js';
import Fastify from 'fastify';
import { exportSPKI, generateKeyPair } from 'jose';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AccessTokens } from '../services/identity/src/sessions/tokens.js';
import { EligibilityService } from '../services/identity/src/eligibility/service.js';
import { startEligibility } from '../services/identity/src/eligibility/server.js';
import { migrateExpenses } from '../services/expenses/src/migrate.js';
import { register } from '../services/expenses/src/routes.js';
import { testCertificates } from './helpers/identity-fixtures.js';

const database = process.env.EXPENSES_TEST_URL ?? process.env.GROUPS_TEST_URL;

// The token verifier and private session RPC are real. Groups decisions are
// explicit fixtures until the authoritative currency response is available.
describe.skipIf(!database)('expense API with verified member tokens', () => {
  const schema = 'expense_auth_' + randomUUID().replaceAll('-', '');
  const groupId = randomUUID();
  const owner = { accountId: randomUUID(), sessionId: randomUUID(), email: 'owner@example.test' };
  const member = { accountId: randomUUID(), sessionId: randomUUID(), email: 'member@example.test' };
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof Fastify>;
  let identity: Awaited<ReturnType<typeof startEligibility>>;
  let tokens: AccessTokens;
  let active = true;
  let unavailable = false;

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: database });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ connectionString: database, options: `-c search_path=${schema}` });
    await migrateExpenses(pool);
    const certificates = testCertificates();
    mkdirSync(resolve('.tmp'), { recursive: true });
    const directory = mkdtempSync(resolve('.tmp/expense-auth-'));
    for (const [target, source] of [['ca.pem', 'ca.pem'], ['key.pem', 'groups-key.pem'], ['cert.pem', 'groups.pem']]) {
      writeFileSync(join(directory, target), certificates.read(source));
    }
    identity = await startEligibility(new EligibilityService({ findBirthDate: async () => '2000-01-01', findRegion: async () => 'IN' }), {
      host: '127.0.0.1', port: 0, allowedClientFingerprint: certificates.groupsFingerprint,
      credentials: grpc.ServerCredentials.createSsl(certificates.read('ca.pem'), [{
        private_key: certificates.read('server-key.pem'), cert_chain: certificates.read('server.pem'),
      }], true),
      sessions: { active: async (userId, sessionId) => {
        if (unavailable) throw new Error('Synthetic unavailable dependency');
        return active && [owner, member].some(person => person.accountId === userId && person.sessionId === sessionId);
      } },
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
    vi.stubEnv('MEMBER_IDENTITY_TLS_DIR', directory);
    app = Fastify();
    register(app, { pool, membership: async (group, userId) => ({
      active: group === groupId && [owner.accountId, member.accountId].some(id => id === userId),
      groupFeaturesAvailable: true, role: 1, currency: 'INR', region: 'IN',
    }) });
    await app.ready();
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    identity?.server.forceShutdown();
    await pool?.end();
    if (admin) {
      try { await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); }
      finally { await admin.end(); }
    }
    vi.unstubAllEnvs();
  });

  async function call(method: 'GET' | 'POST', path: string, person = owner, payload?: object) {
    return app.inject({ method, url: `/v1/groups/${groupId}/${path}`, payload,
      headers: { authorization: 'Bearer ' + await tokens.issue(person), 'idempotency-key': randomUUID() } });
  }

  it('rejects absent or invalid tokens before consulting the ledger', async () => {
    for (const headers of [{}, { authorization: 'Bearer invalid', 'x-user-id': owner.accountId }]) {
      const response = await app.inject({ url: `/v1/groups/${groupId}/balances`, headers });
      expect(response.statusCode).toBe(401);
      expect(response.headers['content-type']).toContain('application/problem+json');
    }
  });

  it('takes sender identity from verified tokens and confirms only as the recipient', async () => {
    const expense = await call('POST', 'expenses', owner, {
      description: 'Shared lunch', payerId: owner.accountId, totalMinor: '200',
      split: { mode: 'equal', userIds: [owner.accountId, member.accountId] },
    });
    expect(expense.statusCode, expense.body).toBe(201);
    const payment = await call('POST', 'settlements', member, { toUserId: owner.accountId, amountMinor: '100' });
    expect(payment.statusCode, payment.body).toBe(201);
    expect(payment.json()).toMatchObject({ fromUserId: member.accountId, status: 'pending' });
    const path = `settlements/${payment.json().id}/confirm`;
    expect((await call('POST', path, member)).statusCode).toBe(403);
    const confirmed = await call('POST', path);
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    const balances = await call('GET', 'balances');
    expect(balances.statusCode, balances.body).toBe(200);
    expect(balances.json().balances.every((item: { netMinor: string }) => item.netMinor === '0')).toBe(true);
  });

  it('rechecks revoked sessions and fails closed when Identity is unavailable', async () => {
    active = false;
    try {
      expect((await call('GET', 'balances')).statusCode).toBe(401);
      expect((await call('POST', 'settlements', member, { toUserId: owner.accountId, amountMinor: '1' })).statusCode).toBe(401);
    } finally { active = true; }
    unavailable = true;
    try {
      const response = await call('GET', 'balances');
      expect(response.statusCode).toBe(503);
      expect(response.body).not.toContain('Synthetic unavailable dependency');
    } finally { unavailable = false; }
  });
});
