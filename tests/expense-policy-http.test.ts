import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as grpc from '@grpc/grpc-js';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { exportSPKI, generateKeyPair } from 'jose';
import pg from 'pg';
import Ajv from 'ajv/dist/2020.js';
import formats from 'ajv-formats';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccessTokens } from '../services/identity/src/sessions/tokens.js';
import { EligibilityService } from '../services/identity/src/eligibility/service.js';
import { startEligibility } from '../services/identity/src/eligibility/server.js';
import { testCertificates } from './helpers/identity-fixtures.js';
import { migrateExpenses } from '../services/expenses/src/migrate.js';
import { register } from '../services/expenses/src/routes.js';
import { validGrant, permits, type PolicyGrant } from '../packages/member-auth/admin.js';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const url = process.env.EXPENSES_TEST_URL ?? process.env.GROUPS_TEST_URL;
const path = '/v1/admin/policies/expenses';
const global = { type: 'global' as const };

const adminPerson = {
  accountId: randomUUID(),
  sessionId: randomUUID(),
  email: 'admin@example.test',
};

const memberPerson = {
  accountId: randomUUID(),
  sessionId: randomUUID(),
  email: 'member@example.test',
};

const group = randomUUID();
const org = randomUUID();

it('recognizes explicit Expenses grants without allowing other domains or scopes', () => {
  const grant = { domain: 'expenses' as const, type: 'region' as const, id: 'US' };
  expect(validGrant(grant)).toBe(true);
  expect(validGrant({ ...grant, domain: 'unknown' })).toBe(false);

  const actor = {
    userId: adminPerson.accountId,
    sessionId: adminPerson.sessionId,
    expiresAt: 0,
    grants: [grant],
  };

  expect(permits(actor, 'expenses', { type: 'region', id: 'US' })).toBe(true);
  expect(permits(actor, 'expenses', global)).toBe(false);
  expect(permits(actor, 'expenses', { type: 'region', id: 'IN' })).toBe(false);
  expect(permits(actor, 'groups', { type: 'region', id: 'US' })).toBe(false);
});

// JWT verification and session-status mTLS RPC are real; Groups decisions are explicit fixtures here.
describe.skipIf(!url)('expense policy HTTP with signed admin sessions', () => {
  const schema = 'expense_policy_http_' + randomUUID().replaceAll('-', '');
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof Fastify>;
  let identity: Awaited<ReturnType<typeof startEligibility>>;
  let tokens: AccessTokens;
  let expired: AccessTokens;
  let active = true;
  let unavailable = false;
  let context: { region?: string; organizationId?: string } = { region: 'US' };

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
    await migrateExpenses(pool);
    const cert = testCertificates();
    mkdirSync(resolve('.tmp'), { recursive: true });
    const directory = mkdtempSync(resolve('.tmp/expense-policy-auth-'));

    for (const [target, source] of [
      ['ca.pem', 'ca.pem'],
      ['key.pem', 'groups-key.pem'],
      ['cert.pem', 'groups.pem'],
    ]) {
      writeFileSync(join(directory, target), cert.read(source));
    }

    identity = await startEligibility(
      new EligibilityService({ findBirthDate: async () => '2000-01-01', findRegion: async () => 'IN' }),
      {
        host: '127.0.0.1',
        port: 0,
        allowedClientFingerprint: cert.groupsFingerprint,
        credentials: grpc.ServerCredentials.createSsl(
          cert.read('ca.pem'),
          [
            {
              private_key: cert.read('server-key.pem'),
              cert_chain: cert.read('server.pem'),
            },
          ],
          true,
        ),
        sessions: {
          active: async (userId, sessionId) => {
            if (unavailable) throw new Error('Synthetic session outage');
            return (
              active &&
              [adminPerson, memberPerson].some(
                person => person.accountId === userId && person.sessionId === sessionId,
              )
            );
          },
        },
      },
    );

    const pair = await generateKeyPair('ES256', { extractable: true });

    const configuration = {
      ...pair,
      issuer: 'expense-policy-test',
      audience: 'expense-policy',
      keyId: randomUUID(),
    };

    tokens = new AccessTokens(configuration);
    expired = new AccessTokens({ ...configuration, now: () => Date.now() - 400000 });
    const publicFile = join(directory, 'public.pem');
    writeFileSync(publicFile, await exportSPKI(pair.publicKey));
    for (const [name, value] of Object.entries({
      MEMBER_JWT_PUBLIC_KEY_FILE: publicFile,
      MEMBER_JWT_ISSUER: configuration.issuer,
      MEMBER_JWT_AUDIENCE: configuration.audience,
      MEMBER_JWT_KEY_ID: configuration.keyId,
      MEMBER_IDENTITY_TARGET: 'localhost:' + identity.port,
      MEMBER_IDENTITY_TLS_DIR: directory,
    }))
      vi.stubEnv(name, value);
    app = Fastify();

    register(app, {
      pool,
      membership: async () => ({
        active: true,
        groupFeaturesAvailable: true,
        role: 1,
        currency: 'USD',
        ...context,
      }),
    });

    if (process.env.EXPENSE_POLICY_BROWSER_TEST === '1') {
      const bundle = await build({
        entryPoints: ['tests/fixtures/expense-policy-screen.tsx'],
        bundle: true,
        write: false,
        format: 'esm',
        jsx: 'automatic',
        define: { 'process.env.NODE_ENV': '"production"' },
      });

      app.get('/', async (_request: FastifyRequest, reply: FastifyReply) =>
        reply
          .type('text/html')
          .send(
            '<!doctype html><html><body><div id="root"></div><script type="module" src="/screen.js"></script></body></html>',
          ),
      );

      app.get('/screen.js', async (_request: FastifyRequest, reply: FastifyReply) =>
        reply.type('text/javascript').send(bundle.outputFiles[0].text),
      );

      app.get('/fixture/session', async (_request: FastifyRequest, reply: FastifyReply) =>
        reply.header('Cache-Control', 'no-store').send({
          accessToken: await tokens.issueAdmin(adminPerson, [
            { domain: 'expenses', type: 'global' },
          ]),
          tokenType: 'Bearer',
          expiresIn: 300,
        }),
      );
    }

    await app.ready();
  }, 30000);

  beforeEach(async () => {
    active = true;
    unavailable = false;
    context = { region: 'US' };

    await pool.query(
      'TRUNCATE expense_policy_overrides,expense_policy_audit,expense_policy_receipts,expense_parent_decision_receipts,expense_parent_payment_requests,expense_mutation_receipts,expense_payment_reminders,expense_confirmation_receipts,expense_settlements,expense_event_outbox,expense_shares,expenses,expense_ledgers',
    );

    await pool.query('UPDATE expense_policy SET enabled=true,revision=1');
    await pool.query("SELECT setval('expense_policy_revision_seq',1,true)");
  });

  afterAll(async () => {
    await app?.close();
    identity?.server.forceShutdown();
    await pool?.end();

    if (admin) {
      try {
        await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      } finally {
        await admin.end();
      }
    }

    vi.unstubAllEnvs();
  });

  const grants: PolicyGrant[] = [{ domain: 'expenses', ...global }];

  async function read(token?: string, query = '?scopeType=global', headers = {}) {
    return app.inject({
      url: path + query,
      headers: {
        authorization: 'Bearer ' + (token ?? (await tokens.issueAdmin(adminPerson, grants))),
        ...headers,
      },
    });
  }

  const input = (enabled: boolean, version = 'v1', scope: object = global) => ({
    scope,
    expectedVersion: version,
    values: { enabled },
    reason: 'Synthetic policy update',
  });

  async function put(body: unknown, key: string = randomUUID(), headers = {}, token?: string) {
    return app.inject({
      method: 'PUT',
      url: path,
      payload: body as object,
      headers: {
        authorization: 'Bearer ' + (token ?? (await tokens.issueAdmin(adminPerson, grants))),
        'idempotency-key': key,
        ...headers,
      },
    });
  }

  async function member(
    operation = 'balances',
    method: 'GET' | 'POST' = 'GET',
    payload?: object,
    headers = {},
  ) {
    return app.inject({
      method,
      url: `/v1/groups/${group}/${operation}`,
      payload,
      headers: {
        authorization: 'Bearer ' + (await tokens.issue(memberPerson)),
        'idempotency-key': randomUUID(),
        ...headers,
      },
    });
  }

  it('requires current elevated sessions and reauthorizes conditional reads', async () => {
    expect((await app.inject({ url: path + '?scopeType=global' })).statusCode).toBe(401);
    expect((await read('invalid')).statusCode).toBe(403);
    expect((await read(await tokens.issue(memberPerson))).statusCode).toBe(403);
    expect((await read(await expired.issueAdmin(adminPerson, grants))).statusCode).toBe(403);

    expect(
      (await read(await tokens.issueAdmin(adminPerson, [{ domain: 'groups', ...global }])))
        .statusCode,
    ).toBe(403);

    const first = await read();
    expect(first.statusCode).toBe(200);
    expect(first.headers.etag).toBe('"v1"');
    expect((await read(undefined, undefined, { 'if-none-match': '"v1"' })).statusCode).toBe(304);
    active = false;
    expect((await read(undefined, undefined, { 'if-none-match': '"v1"' })).statusCode).toBe(401);
    active = true;
    unavailable = true;
    expect((await read()).statusCode).toBe(503);
  });

  it('restricts region grants to their own domain and scope on reads and writes', async () => {
    const token = await tokens.issueAdmin(adminPerson, [
      { domain: 'expenses', type: 'region', id: 'US' },
    ]);

    expect((await read(token)).statusCode).toBe(403);
    expect((await read(token, '?scopeType=region&scopeId=IN')).statusCode).toBe(403);
    expect((await read(token, '?scopeType=organization&scopeId=' + org)).statusCode).toBe(403);
    expect((await read(token, '?scopeType=region&scopeId=US')).statusCode).toBe(200);
    expect((await put(input(false), undefined, {}, token)).statusCode).toBe(403);

    expect(
      (await put(input(false, 'v1', { type: 'region', id: 'US' }), undefined, {}, token))
        .statusCode,
    ).toBe(200);
  });

  it('serves history and restore only inside the admin scope', async () => {
    const us = { type: 'region', id: 'US' };
    const own = '?scopeType=region&scopeId=US';
    const token = await tokens.issueAdmin(adminPerson, [
      { domain: 'expenses', type: 'region', id: 'US' },
    ]);
    const history = async (query: string, credential?: string) => app.inject({
      url: path + '/history' + query,
      headers: {
        authorization: 'Bearer ' + (credential ?? (await tokens.issueAdmin(adminPerson, grants))),
      },
    });
    const restore = async (
      scope: object,
      expectedVersion: string,
      credential = token,
      key: string = randomUUID(),
      headers = {},
    ) => app.inject({
      method: 'POST',
      url: path + '/rollback',
      headers: { authorization: 'Bearer ' + credential, 'idempotency-key': key, ...headers },
      payload: { scope, version: 'v2', expectedVersion, reason: 'Undo' },
    });

    expect((await put(input(false, 'v1', us))).statusCode).toBe(200);
    expect((await put(input(true, 'v2', us))).statusCode).toBe(200);

    const page = await history(own, token);
    expect(page.statusCode, page.body).toBe(200);
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.json().items.map((item: { version: number }) => item.version)).toEqual([3, 2]);
    expect((await history(own + '&before=3', token)).json().items).toHaveLength(1);
    expect((await history(own + '&before=0', token)).statusCode).toBe(400);
    expect((await history(own + '&other=x', token)).statusCode).toBe(400);

    for (const query of [
      '?scopeType=global',
      '?scopeType=region&scopeId=IN',
      '?scopeType=organization&scopeId=' + org,
    ]) {
      expect((await history(query, token)).statusCode, query).toBe(403);
    }

    expect((await history(own, await tokens.issue(memberPerson))).statusCode).toBe(403);
    expect((await restore(global, 'v1')).statusCode).toBe(403);
    expect((await restore({ type: 'region', id: 'IN' }, 'v1')).statusCode).toBe(403);
    expect((await restore(us, 'v2')).statusCode).toBe(409);
    expect((await restore(us, 'v2', token, undefined, { 'if-match': '"v2"' })).statusCode).toBe(412);
    expect((await restore(us, 'v3', token, 'short')).statusCode).toBe(400);

    const key = randomUUID();
    const restored = await restore(us, 'v3', token, key);
    expect(restored.json()).toEqual({ scope: us, version: 'v4', values: { enabled: false } });
    expect((await restore(us, 'v3', token, key)).json()).toEqual(restored.json());
    expect((await member()).statusCode).toBe(403);
    active = false;
    expect((await restore(us, 'v3', token, key)).statusCode).toBe(401);
  });

  it('atomically saves policy, private audit, receipt and safe event, with retry/version guards', async () => {
    const key = randomUUID();
    const body = input(false);
    const changed = await put(body, key);
    expect(changed.statusCode, changed.body).toBe(200);
    expect(changed.json()).toMatchObject({ version: 'v2', values: { enabled: false } });
    expect((await put(body, key)).json()).toEqual(changed.json());
    expect((await put({ ...body, reason: 'Changed request' }, key)).statusCode).toBe(409);
    expect((await put(body)).statusCode).toBe(409);
    expect((await put(body, undefined, { 'if-match': '"v1"' })).statusCode).toBe(412);
    expect((await put(input(true, 'v2'), undefined, { 'if-match': '"v1"' })).statusCode).toBe(412);
    expect((await pool.query('SELECT * FROM expense_policy_audit')).rowCount).toBe(1);
    expect((await pool.query('SELECT * FROM expense_policy_receipts')).rowCount).toBe(1);
    const events = (await pool.query('SELECT payload FROM expense_event_outbox')).rows;
    expect(events).toHaveLength(1);
    const ajv = new Ajv({ strict: false });
    formats(ajv);

    expect(
      ajv.compile(JSON.parse(readFileSync('docs v2/valkey-events.schema.json', 'utf8')))(
        events[0].payload,
      ),
    ).toBe(true);

    expect(JSON.stringify(events[0].payload)).not.toContain(body.reason);
    expect((await member()).statusCode).toBe(403);
    expect((await read()).statusCode).toBe(200);
    expect((await put(input(true, 'v2'))).statusCode).toBe(200);
    expect((await member()).statusCode).toBe(200);
  });

  it('enforces trusted scope context on every member operation without accepting forged headers', async () => {
    expect((await put(input(false, 'v1', { type: 'region', id: 'US' }))).statusCode).toBe(200);

    const expense = {
      description: 'Lunch',
      payerId: memberPerson.accountId,
      totalMinor: '100',
      split: { mode: 'equal', userIds: [memberPerson.accountId] },
    };

    const operations: [string, 'GET' | 'POST', object?][] = [
      ['expenses', 'GET'],
      ['balances', 'GET'],
      ['settlements', 'GET'],
      ['expenses', 'POST', expense],
      ['settlements', 'POST', { toUserId: adminPerson.accountId, amountMinor: '100' }],
      ['settlements/' + randomUUID() + '/confirm', 'POST'],
    ];

    for (const [operation, method, payload] of operations) {
      expect(
        (await member(operation, method, payload, { 'x-region': 'IN', 'x-organization-id': org }))
          .statusCode,
        operation,
      ).toBe(403);
    }

    context = { region: 'IN' };
    expect((await member()).statusCode).toBe(200);
    context = { region: 'US', organizationId: org };
    expect((await put(input(true, 'v1', { type: 'organization', id: org }))).statusCode).toBe(200);
    expect((await member()).statusCode).toBe(200);
    context = {};
    expect((await member()).statusCode).toBe(503);
  });

  it('rejects malformed scopes, values and retry keys before creating effects', async () => {
    for (const query of [
      '?scopeType=region&scopeId=us',
      '?scopeType=global&scopeId=US',
      '?scopeType=global&other=x',
      '?scopeType=global&scopeType=region',
    ]) {
      expect((await read(undefined, query)).statusCode).toBe(400);
    }

    for (const body of [
      null,
      [],
      { ...input(false), values: { enabled: 'false' } },
      { ...input(false), values: { enabled: false, extra: true } },
      { ...input(false), reason: ' ' },
      { ...input(false), extra: true },
    ])
      expect((await put(body)).statusCode).toBe(400);
    expect((await put(input(false), 'short')).statusCode).toBe(400);
    expect((await pool.query('SELECT * FROM expense_policy_audit')).rowCount).toBe(0);
  });

  it.skipIf(process.env.EXPENSE_POLICY_BROWSER_TEST !== '1')(
    'loads and edits Expenses in Chrome against real storage and signed-session authentication',
    async () => {
      const origin = await app.listen({ host: '127.0.0.1', port: 0 });
      const browser = await chromium.launch({ channel: 'chrome', headless: true });

      try {
        const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(origin);
        await page.getByRole('button', { name: 'Load policy', exact: true }).click();
        await page.getByText('Version v1', { exact: true }).waitFor();
        await page.getByLabel('enabled', { exact: true }).uncheck();
        await page.getByLabel('Reason for change').fill('Synthetic browser policy review');
        await page.getByRole('button', { name: 'Save policy', exact: true }).click();
        await page.getByText('Version v2', { exact: true }).waitFor();
        expect((await member()).statusCode).toBe(403);
        await page.getByRole('button', { name: 'Reload and discard edits', exact: true }).click();
        await page.getByText('Policy loaded.', { exact: true }).waitFor();
        await page.getByLabel('enabled', { exact: true }).check();
        await page.getByLabel('Reason for change').fill('Synthetic browser re-enable');
        await page.getByRole('button', { name: 'Save policy', exact: true }).click();
        await page.getByText('Version v3', { exact: true }).waitFor();
        expect((await member()).statusCode).toBe(200);

        // Bring back v2, which had expenses off, as a new version.
        await page.getByRole('button', { name: 'Load policy history' }).click();
        await page.getByText('Synthetic browser policy review').waitFor();
        await page.getByLabel('Reason for change').fill('Synthetic browser restore');
        await page.getByRole('button', { name: 'Restore version' }).last().click();
        await page.getByRole('button', { name: 'Restore', exact: true }).click();
        await page.getByText('Version v4', { exact: true }).waitFor();
        expect(await page.getByLabel('enabled', { exact: true }).isChecked()).toBe(false);
        expect((await member()).statusCode).toBe(403);
        await page.screenshot({ path: '.tmp/expense-policy-screen.png', fullPage: true });
        active = false;
        await page.getByRole('button', { name: 'Reload and discard edits', exact: true }).click();
        await page.getByText('Version v4', { exact: true }).waitFor({ state: 'hidden' });
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    },
    30000,
  );
});
