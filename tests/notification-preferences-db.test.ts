import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { exportSPKI, generateKeyPair } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PushIdentity, sendBrowserPushes } from '../services/notifications/src/browser-push.js';
import { closePool, getPool } from '../services/notifications/src/db.js';
import { receive } from '../services/notifications/src/delivery.js';
import { register } from '../services/notifications/src/routes.js';
import { testTokens } from './helpers/identity-fixtures.js';

describe.skipIf(!process.env.CU059_TEST_URL)('notification settings on PostgreSQL', () => {
  const schema = 'settings_' + randomUUID().replaceAll('-', '');
  const directory = mkdtempSync(join(tmpdir(), 'circleup-settings-'));
  const path = '/v1/notifications/preferences';
  let app: FastifyInstance;
  let signer: Awaited<ReturnType<typeof testTokens>>;

  beforeAll(async () => {
    const url = new URL(process.env.CU059_TEST_URL!);
    url.searchParams.set('options', '-c search_path=' + schema);
    vi.stubEnv('DATABASE_URL', url.href);
    await getPool().query('CREATE SCHEMA ' + schema);

    const migrations = 'services/notifications/migrations/';
    for (const file of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) {
      await getPool().query(readFileSync(migrations + file, 'utf8'));
    }

    // Real signed tokens, so ownership comes from the credential and not from a fixed local user.
    const pair = await generateKeyPair('ES256');
    signer = await testTokens(Date.now, pair);
    const keyFile = join(directory, 'identity.pem');
    writeFileSync(keyFile, await exportSPKI(pair.publicKey));
    vi.stubEnv('NOTIFICATIONS_PUBLIC_KEY_FILE', keyFile);
    vi.stubEnv('NOTIFICATIONS_TOKEN_ISSUER', signer.configuration.issuer);
    vi.stubEnv('NOTIFICATIONS_TOKEN_AUDIENCE', signer.configuration.audience);
    vi.stubEnv('NOTIFICATIONS_TOKEN_KEY_ID', signer.configuration.keyId);

    app = Fastify();
    register(app);
  });

  afterAll(async () => {
    await getPool().query('DROP SCHEMA ' + schema + ' CASCADE');
    await app?.close();
    await closePool();
    rmSync(directory, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  /** Read or save settings as one member. */
  async function settings(member: string, payload?: object, query = '') {
    const token = await signer.tokens.issue({
      accountId: member,
      sessionId: randomUUID(),
      email: 'member@example.invalid',
    });

    return app.inject({
      method: payload ? 'PUT' : 'GET',
      url: path + query,
      headers: { authorization: 'Bearer ' + token },
      payload,
    });
  }

  it('returns saved choices to their owner only', async () => {
    const [ana, ben] = [randomUUID(), randomUUID()];
    const saved = { email: true, push: false, mutedGroupIds: [randomUUID(), randomUUID()] };
    expect((await settings(ana, saved)).statusCode).toBe(200);

    const own = await settings(ana);
    expect(own.statusCode).toBe(200);
    expect(own.headers['cache-control']).toBe('no-store');
    expect(own.json()).toEqual(saved);

    // Asking for somebody else changes nothing: the token decides.
    const other = await settings(ben, undefined, '?userId=' + ana);
    expect(other.json()).toEqual({ email: false, push: true, mutedGroupIds: [] });
  });

  it('reads defaults that match what the senders do without a row', async () => {
    const [member, group] = [randomUUID(), randomUUID()];
    const defaults = (await settings(member)).json();

    // Reading must not create a row, or this would test saved values instead.
    const rows = await getPool().query('SELECT 1 FROM notification_preferences WHERE user_id=$1', [member]);
    expect(rows.rowCount).toBe(0);

    const queued = await receive({
      id: randomUUID(),
      type: 'invite.created',
      source: 'groups',
      version: 1,
      data: { inviteId: randomUUID(), channel: 'email', groupId: group },
    } as Parameters<typeof receive>[0], member);
    expect(queued === 'queued').toBe(defaults.email);

    // The invitation also made an inbox row, which is what a browser notice announces.
    await getPool().query(
      `INSERT INTO notification_devices(device_id,user_id,platform,endpoint,p256dh,auth)
       VALUES ($1,$2,'web','https://fcm.googleapis.com/fcm/send/a','k','a')`,
      [randomUUID(), member],
    );
    const send = vi.fn<typeof fetch>(async () => new Response(null, { status: 201 }));
    const identity = new PushIdentity(Buffer.alloc(32, 1).toString('base64url'), 'mailto:admin@example.test');
    expect((await sendBrowserPushes(identity, send)) === 1).toBe(defaults.push);
    expect(defaults).toEqual({ email: false, push: true, mutedGroupIds: [] });
  });

  it('refuses a missing or invalid token', async () => {
    for (const headers of [{}, { authorization: 'Bearer invalid' }]) {
      const response = await app.inject({ url: path, headers });
      expect(response.statusCode).toBe(401);
      expect(response.headers['cache-control']).toBe('no-store');
    }
  });
});
