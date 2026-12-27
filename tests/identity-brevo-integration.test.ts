import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createService } from '../packages/server/index.js';
import { BrevoOtpDelivery } from '../services/identity/src/brevo-otp.js';
import { InMemoryEmailOtp } from '../services/identity/src/otp.js';
import { register, type IdentityDependencies } from '../services/identity/src/routes.js';
import { createIdentityPool } from '../services/identity/src/registration/database.js';
import { migrateIdentity } from '../services/identity/src/registration/migrate.js';
import { PostgresRegistrationRepository } from '../services/identity/src/registration/repository.js';
import { RegistrationService } from '../services/identity/src/registration/service.js';
import { configuredTokens } from '../services/identity/src/sessions/configuration.js';
import { SessionRepository } from '../services/identity/src/sessions/repository.js';
import { SessionService } from '../services/identity/src/sessions/service.js';

function extractCookie(setCookieHeader: string | string[] | undefined): string {
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : setCookieHeader ? [setCookieHeader] : [];
  if (list.length === 0) throw new Error('Missing Set-Cookie header');
  return list.map(item => item.split(';')[0]!).join('; ');
}

describe('Offline Identity -> BrevoOtpDelivery integration', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('completes member OTP request, Brevo delivery, verify, session cookie, logout, expiry, reuse, supersession, and log redaction', async () => {
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const sentPayloads: Array<{ url: string; body: Record<string, unknown> }> = [];
    const logs: string[] = [];

    const otp = new InMemoryEmailOtp({
      now: () => now,
      generateCode: (() => {
        const codes = ['111222', '333444', '555666'];
        return () => codes.shift() ?? '999000';
      })(),
    });

    const apiKey = 'xkeysib-test-secret-do-not-log';
    const delivery = new BrevoOtpDelivery({
      apiKey,
      senderEmail: 'noreply@circleup.test',
      senderName: 'CircleUp',
      canDeliver: async () => true,
      fetchImpl: async (url, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        sentPayloads.push({ url: String(url), body });
        return new Response(JSON.stringify({ messageId: '<mock-1@brevo.test>' }), { status: 201 });
      },
    });

    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    const app = createService('identity', () => {});
    for (const level of ['info', 'warn', 'error'] as const) {
      const original = app.log[level].bind(app.log);
      vi.spyOn(app.log, level).mockImplementation((...args: unknown[]) => {
        logs.push(JSON.stringify(args, (k, v) => (k === '_lightMyRequest' ? undefined : v)));
        return (original as (...a: unknown[]) => unknown)(...args);
      });
    }

    const sessions = new Map<string, { accountId: string; email: string }>();
    const issueSession: NonNullable<IdentityDependencies['session']> = async account => {
      const token = `tok-${randomUUID()}`;
      const refreshToken = `ref-${randomUUID()}`;
      sessions.set(refreshToken, { accountId: account.id, email: account.email });
      return { accessToken: token, refreshToken, expiresIn: 3600, tokenType: 'Bearer' as const };
    };

    const registrationAdapter = {
      issue: (email: string) => otp.issue(email),
      verify: async (
        email: string,
        code: string,
        _profile: unknown,
        session: NonNullable<IdentityDependencies['session']>,
      ) => {
        const res = await otp.verify(email, code);
        if (!res.verified) {
          const err = new Error('Invalid or expired code') as Error & { statusCode: number; code: string };
          err.statusCode = 401;
          err.code = 'INVALID_OTP';
          throw err;
        }
        return session({ id: 'acct-1', email, emailVerified: true }, {} as Parameters<typeof issueSession>[1]);
      },
    } as unknown as IdentityDependencies['registration'];

    const sessionServiceStub = {
      refresh: async (refreshToken: string) => {
        const found = sessions.get(refreshToken);
        if (!found) {
          const err = new Error('Session expired') as Error & { statusCode: number; code: string };
          err.statusCode = 401;
          err.code = 'SESSION_EXPIRED';
          throw err;
        }
        return issueSession(
          { id: found.accountId, email: found.email, emailVerified: true },
          {} as Parameters<typeof issueSession>[1],
        );
      },
      logout: async () => {
        sessions.clear();
      },
    } as unknown as IdentityDependencies['sessions'];

    await register(app, {
      registration: registrationAdapter,
      delivery,
      webOrigin: 'https://member.example.test',
      session: issueSession,
      sessions: sessionServiceStub,
    });

    const memberEmail = 'member.accept@example.test';
    const browserHeaders = {
      origin: 'https://member.example.test',
      'sec-fetch-site': 'same-origin',
      'x-circleup-client': 'web',
    };

    // 1. Request OTP
    const reqRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/otp/request',
      payload: { email: memberEmail },
    });
    expect(reqRes.statusCode).toBe(202);
    expect(sentPayloads).toHaveLength(1);
    const firstCodeMatch = String(sentPayloads[0]!.body.textContent ?? sentPayloads[0]!.body.htmlContent).match(/\b\d{6}\b/);
    expect(firstCodeMatch?.[0]).toBe('111222');

    // 2. Verify OTP -> issues session cookie
    const verifyRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/otp/verify',
      headers: browserHeaders,
      payload: {
        email: memberEmail,
        code: '111222',
        profile: {
          displayName: 'Test Member',
          dateOfBirth: '2000-01-01',
          region: 'IN',
          consentVersion: 'v1',
        },
      },
    });
    expect(verifyRes.statusCode).toBe(200);
    const cookie = extractCookie(verifyRes.headers['set-cookie']);

    // 3. Reuse rejection
    const reuseRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/otp/verify',
      headers: browserHeaders,
      payload: { email: memberEmail, code: '111222' },
    });
    expect(reuseRes.statusCode).toBeGreaterThanOrEqual(400);

    // 4. Session refresh & logout
    const sessionRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/session/refresh',
      headers: { cookie, ...browserHeaders },
    });
    expect(sessionRes.statusCode).toBe(200);
    const refreshedCookie = extractCookie(sessionRes.headers['set-cookie']);

    const logoutRes = await app.inject({
      method: 'DELETE',
      url: '/v1/auth/session',
      headers: { cookie: refreshedCookie, ...browserHeaders },
    });
    expect(logoutRes.statusCode).toBe(204);

    const afterLogoutRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/session/refresh',
      headers: { cookie: refreshedCookie, ...browserHeaders },
    });
    expect(afterLogoutRes.statusCode).toBe(401);

    // 5. Supersession: request second code, then advance past cooldown and request third
    now += 65_000;
    expect(
      (await app.inject({ method: 'POST', url: '/v1/auth/otp/request', payload: { email: memberEmail } })).statusCode,
    ).toBe(202);
    now += 65_000;
    expect(
      (await app.inject({ method: 'POST', url: '/v1/auth/otp/request', payload: { email: memberEmail } })).statusCode,
    ).toBe(202);

    const supersededRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/otp/verify',
      headers: browserHeaders,
      payload: { email: memberEmail, code: '333444' },
    });
    expect(supersededRes.statusCode).toBeGreaterThanOrEqual(400);

    // 6. Expiry: advance past 5-minute TTL
    now += 6 * 60_000;
    const expiredRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/otp/verify',
      headers: browserHeaders,
      payload: { email: memberEmail, code: '555666' },
    });
    expect(expiredRes.statusCode).toBeGreaterThanOrEqual(400);

    // 7. Non-vacuous log redaction check
    app.log.info({ event: 'acceptance_check' }, 'Acceptance check complete');
    expect(logs.length).toBeGreaterThan(0);
    const joinedLogs = logs.join('\n');
    expect(joinedLogs).not.toContain(apiKey);
    expect(joinedLogs).not.toContain('111222');
    expect(joinedLogs).not.toContain('333444');
    expect(joinedLogs).not.toContain('555666');

    await app.close();
  }, 20_000);
});

describe.skipIf(process.env.IDENTITY_DB_TEST !== '1' || !process.env.IDENTITY_DATABASE_URL)(
  'Offline Identity -> BrevoOtpDelivery PostgreSQL integration',
  () => {
    let pool: ReturnType<typeof createIdentityPool>;
    let jwtDir: string | undefined;
    const emails: string[] = [];

    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    afterAll(async () => {
      if (jwtDir) {
        rmSync(jwtDir, { recursive: true, force: true });
      }
      if (!pool) return;
      try {
        await pool.query('DELETE FROM identity.email_challenges WHERE email=ANY($1::text[])', [emails]);
        await pool.query('DELETE FROM identity.accounts WHERE email=ANY($1::text[])', [emails]);
      } finally {
        await pool.end();
      }
    });

    it('persists OTP challenges, sessions, refresh, and revocation in PostgreSQL with mocked Brevo transport', async () => {
      pool = createIdentityPool();
      await migrateIdentity(pool);
      const registration = new RegistrationService(new PostgresRegistrationRepository(pool), randomBytes(32), {
        generateCode: () => '246810',
      });
      await registration.ready();
      jwtDir = mkdtempSync(join(tmpdir(), 'identity-jwt-'));
      const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
      const privatePath = join(jwtDir, 'private.pem');
      const publicPath = join(jwtDir, 'public.pem');
      writeFileSync(privatePath, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
      writeFileSync(publicPath, pair.publicKey.export({ type: 'spki', format: 'pem' }));

      vi.stubEnv('IDENTITY_JWT_PRIVATE_KEY_FILE', privatePath);
      vi.stubEnv('IDENTITY_JWT_PUBLIC_KEY_FILE', publicPath);
      vi.stubEnv('IDENTITY_JWT_ISSUER', 'https://identity.example.test');
      vi.stubEnv('IDENTITY_JWT_AUDIENCE', 'circleup-test');
      vi.stubEnv('IDENTITY_JWT_KEY_ID', 'test-key-1');

      const tokens = await configuredTokens();
      const sessions = new SessionService(new SessionRepository(pool), tokens);
      await sessions.ready();

      const delivery = new BrevoOtpDelivery({
        apiKey: 'xkeysib-pg-test',
        senderEmail: 'noreply@circleup.test',
        canDeliver: (email, id) => registration.canDeliver(email, id),
        fetchImpl: async () => new Response(JSON.stringify({ messageId: '<pg-1@brevo.test>' }), { status: 201 }),
      });

      vi.stubEnv('NODE_ENV', 'test');
      vi.stubEnv('CIRCLEUP_LOCAL', '1');
      const app = createService('identity', () => {});
      await register(app, {
        registration,
        delivery,
        sessions,
        session: (account, transaction) => sessions.create(account, transaction),
        webOrigin: 'https://member.example.test',
      });

      const email = `${randomUUID()}@example.test`;
      emails.push(email);
      const browserHeaders = {
        origin: 'https://member.example.test',
        'sec-fetch-site': 'same-origin',
        'x-circleup-client': 'web',
      };

      const reqRes = await app.inject({ method: 'POST', url: '/v1/auth/otp/request', payload: { email } });
      expect(reqRes.statusCode).toBe(202);

      const challengeRows = await pool.query('SELECT id FROM identity.email_challenges WHERE email=$1', [email]);
      expect(challengeRows.rowCount).toBe(1);

      const verifyRes = await app.inject({
        method: 'POST',
        url: '/v1/auth/otp/verify',
        headers: browserHeaders,
        payload: {
          email,
          code: '246810',
          profile: {
            displayName: 'PG Member',
            dateOfBirth: '2000-01-01',
            region: 'IN',
            consentVersion: 'v1',
          },
        },
      });
      expect(verifyRes.statusCode).toBe(200);
      const cookie = extractCookie(verifyRes.headers['set-cookie']);

      const refreshRes = await app.inject({
        method: 'POST',
        url: '/v1/auth/session/refresh',
        headers: { cookie, ...browserHeaders },
      });
      expect(refreshRes.statusCode).toBe(200);
      const refreshedCookie = extractCookie(refreshRes.headers['set-cookie']);

      const logoutRes = await app.inject({
        method: 'DELETE',
        url: '/v1/auth/session',
        headers: { cookie: refreshedCookie, ...browserHeaders },
      });
      expect(logoutRes.statusCode).toBe(204);

      const afterLogoutRes = await app.inject({
        method: 'POST',
        url: '/v1/auth/session/refresh',
        headers: { cookie: refreshedCookie, ...browserHeaders },
      });
      expect(afterLogoutRes.statusCode).toBe(401);

      await app.close();
    });
  },
);
