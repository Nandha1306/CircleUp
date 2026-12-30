import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import * as grpc from '@grpc/grpc-js';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createService } from '../packages/server/index.js';
import { register } from '../services/identity/src/routes.js';
import { FakeOtpMailbox } from '../services/identity/src/otp-delivery.js';
import { createIdentityPool } from '../services/identity/src/registration/database.js';
import { migrateIdentity } from '../services/identity/src/registration/migrate.js';
import { RegistrationService } from '../services/identity/src/registration/service.js';
import { PostgresRegistrationRepository } from '../services/identity/src/registration/repository.js';
import { SessionRepository } from '../services/identity/src/sessions/repository.js';
import { SessionService } from '../services/identity/src/sessions/service.js';
import { EligibilityService } from '../services/identity/src/eligibility/service.js';
import { PostgresEligibilityAccounts } from '../services/identity/src/eligibility/repository.js';
import {
  eligibilityDefinition,
  startEligibility,
} from '../services/identity/src/eligibility/server.js';
import { identityChecker } from '../services/groups/src/eligibility.js';
import { testCertificates, testTokens } from './helpers/identity-fixtures.js';

describe.skipIf(process.env.IDENTITY_DB_TEST !== '1')(
  'NA-A02 durable sessions and live eligibility',
  () => {
    let pool: ReturnType<typeof createIdentityPool>;
    let sessions: SessionService;
    let registration: RegistrationService;
    let keys: Awaited<ReturnType<typeof testTokens>>;
    const emails: string[] = [];
    const now = Date.parse('2026-12-20T00:00:00Z');
    // Tests move this clock to step past the refresh retry window.
    let clock = now;

    const profile = {
      displayName: 'Ana',
      dateOfBirth: '2000-01-01',
      region: 'IN',
      consentVersion: 'v1',
    };

    /** Give each case independent records; never truncate user or shared test data. */
    function email() {
      const value = `${randomUUID()}@example.test`;
      emails.push(value);
      return value;
    }

    /** Run the actual OTP/account/session transaction using deterministic local OTP delivery digits. */
    async function login() {
      const user = email();
      await registration.issue(user);

      const result = await registration.verify(user, '012345', profile, (account, transaction) =>
        sessions.create(account, transaction),
      );

      return { user, result, identity: await sessions.authenticate(result.accessToken) };
    }

    beforeAll(async () => {
      pool = createIdentityPool();
      await migrateIdentity(pool);
      await migrateIdentity(pool);
      keys = await testTokens(() => now);
      sessions = new SessionService(new SessionRepository(pool), keys.tokens, () => clock);

      registration = new RegistrationService(
        new PostgresRegistrationRepository(pool),
        randomBytes(32),
        {
          now: () => now,
          generateCode: () => '012345',
        },
      );

      await sessions.ready();
    });

    afterAll(async () => {
      if (!pool) return;

      try {
        await pool.query('DELETE FROM identity.email_challenges WHERE email=ANY($1::text[])', [
          emails,
        ]);

        await pool.query('DELETE FROM identity.accounts WHERE email=ANY($1::text[])', [emails]);
      } finally {
        await pool.end();
      }
    });

    it('migrates once, persists only refresh digests and authenticates across service instances', async () => {
      const { result, identity } = await login();

      const rows = (
        await pool.query('SELECT * FROM identity.refresh_credentials WHERE session_id=$1', [
          identity.sessionId,
        ])
      ).rows;

      expect(rows).toHaveLength(1);
      expect(rows[0].digest).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(rows)).not.toContain(result.refreshToken);
      const restarted = new SessionService(new SessionRepository(pool), keys.tokens, () => now);
      expect(await restarted.authenticate(result.accessToken)).toEqual(identity);

      expect(
        (await pool.query('SELECT version FROM identity.schema_migrations ORDER BY version')).rows,
      ).toEqual([
        { version: 1 },
        { version: 2 },
        { version: 3 },
        { version: 4 },
        { version: 5 },
        { version: 6 },
        { version: 7 },
        { version: 8 },
        { version: 9 },
        { version: 10 },
        { version: 11 },
      ]);
    });

    it('commits rotation and replay revocation including the replacement generation', async () => {
      const { result } = await login();
      const next = await sessions.refresh(result.refreshToken!);
      expect(next.refreshToken).not.toBe(result.refreshToken);
      clock += 31_000;
      await expect(sessions.refresh(result.refreshToken!)).rejects.toMatchObject({ status: 401 });
      await expect(sessions.refresh(next.refreshToken)).rejects.toMatchObject({ status: 401 });
      await expect(sessions.authenticate(next.accessToken)).rejects.toMatchObject({ status: 401 });
    });

    it('issues a new token when the reply to a refresh was lost, and cancels the lost one', async () => {
      const { result } = await login();
      clock += 1000;
      const lost = await sessions.refresh(result.refreshToken!);
      clock += 5000;
      const retried = await sessions.refresh(result.refreshToken!);

      expect(retried.refreshToken).not.toBe(lost.refreshToken);
      clock += 1000;
      const next = await sessions.refresh(retried.refreshToken);

      // Somebody presenting the cancelled token means it was copied: end the whole login.
      await expect(sessions.refresh(lost.refreshToken)).rejects.toMatchObject({ status: 401 });
      await expect(sessions.refresh(next.refreshToken)).rejects.toMatchObject({ status: 401 });
    });

    it('revokes an old token whose replacement was already used, even within the window', async () => {
      const { result } = await login();
      clock += 1000;
      const next = await sessions.refresh(result.refreshToken!);
      clock += 1000;
      const latest = await sessions.refresh(next.refreshToken);

      await expect(sessions.refresh(result.refreshToken!)).rejects.toMatchObject({ status: 401 });
      await expect(sessions.refresh(latest.refreshToken)).rejects.toMatchObject({ status: 401 });
    });

    it('serializes two refreshes of one token and leaves only one replacement usable', async () => {
      const { result } = await login();
      clock += 1000;

      const [first, second] = await Promise.all([
        sessions.refresh(result.refreshToken!),
        sessions.refresh(result.refreshToken!),
      ]);

      expect(first.refreshToken).not.toBe(second.refreshToken);
      const { rows } = await pool.query(
        `SELECT count(*)::int AS unused FROM identity.refresh_credentials r
         JOIN identity.sessions s ON s.id=r.session_id
         JOIN identity.accounts a ON a.id=s.account_id
         WHERE r.used_at IS NULL AND s.id IN (SELECT session_id FROM identity.refresh_credentials WHERE digest=$1)`,
        [createHash('sha256').update(result.refreshToken!).digest('hex')],
      );
      expect(rows[0].unused).toBe(1);
    });

    it('logout revokes only the selected device family', async () => {
      const { result, identity } = await login();

      const other = await new SessionRepository(pool).transaction(writer =>
        sessions.create(
          {
            id: identity.accountId,
            email: identity.email,
            emailVerified: true,
          },
          writer,
        ),
      );

      await sessions.logout(result.accessToken);

      await expect(sessions.authenticate(result.accessToken)).rejects.toMatchObject({
        status: 401,
      });

      await expect(sessions.refresh(result.refreshToken!)).rejects.toMatchObject({ status: 401 });

      expect(await sessions.authenticate(other.accessToken)).toMatchObject({
        accountId: identity.accountId,
      });
    });

    it('rolls back account, session and OTP when the session boundary fails after writing', async () => {
      const user = email();
      await registration.issue(user);

      await expect(
        registration.verify(user, '012345', profile, async (account, writer) => {
          await sessions.create(account, writer);
          throw new Error('Injected failure after session write');
        }),
      ).rejects.toThrow('Injected failure');

      expect(
        (await pool.query('SELECT id FROM identity.accounts WHERE email=$1', [user])).rowCount,
      ).toBe(0);

      expect(
        (await pool.query('SELECT consumed FROM identity.email_challenges WHERE email=$1', [user]))
          .rows[0].consumed,
      ).toBe(false);

      expect(
        await registration.verify(user, '012345', profile, (account, writer) =>
          sessions.create(account, writer),
        ),
      ).toHaveProperty('refreshToken');
    });

    it('rejects expired families and does not extend absolute expiry on refresh', async () => {
      const short = new SessionService(new SessionRepository(pool), keys.tokens, () => now, 1000);
      const { identity } = await login();

      const result = await new SessionRepository(pool).transaction(writer =>
        short.create(
          {
            id: identity.accountId,
            email: identity.email,
            emailVerified: true,
          },
          writer,
        ),
      );

      const later = new SessionService(new SessionRepository(pool), keys.tokens, () => now + 1000);
      await expect(later.refresh(result.refreshToken)).rejects.toMatchObject({ status: 401 });
      await expect(later.authenticate(result.accessToken)).rejects.toMatchObject({ status: 401 });
    });

    it('preserves an active refresh if signing fails during rotation', async () => {
      const { result } = await login();

      const failing = new SessionService(
        new SessionRepository(pool),
        {
          lifetimeSeconds: 900,
          issue: async () => {
            throw new Error('Signing unavailable');
          },
        } as unknown as typeof keys.tokens,
        () => now,
      );

      await expect(failing.refresh(result.refreshToken!)).rejects.toThrow('Signing unavailable');
      expect(await sessions.refresh(result.refreshToken!)).toHaveProperty('accessToken');
    });

    it('serves real mobile login, refresh and logout and rejects hostile browser context', async () => {
      const previous = process.env.CIRCLEUP_LOCAL;
      process.env.CIRCLEUP_LOCAL = '1';
      const mailbox = new FakeOtpMailbox();

      const app = createService('identity', app =>
        register(app, {
          registration,
          sessions,
          delivery: mailbox,
          webOrigin: 'https://localhost',
          session: (account, writer) => sessions.create(account, writer),
        }),
      );

      const user = email();
      const headers = { 'x-circleup-client': 'mobile' };

      try {
        expect(
          (
            await app.inject({
              method: 'POST',
              url: '/v1/auth/otp/request',
              payload: { email: user },
            })
          ).statusCode,
        ).toBe(202);

        const rejected = await app.inject({
          method: 'POST',
          url: '/v1/auth/otp/verify',
          headers: { 'x-circleup-client': 'web', origin: 'https://evil.example' },
          payload: { email: user, code: mailbox.read(user)[0].code, profile },
        });

        expect(rejected.statusCode).toBe(403);

        const logged = await app.inject({
          method: 'POST',
          url: '/v1/auth/otp/verify',
          headers,
          payload: { email: user, code: mailbox.read(user)[0].code, profile },
        });

        expect(logged.statusCode).toBe(200);
        expect(logged.headers['cache-control']).toBe('no-store');
        expect(logged.headers['set-cookie']).toBeUndefined();

        const refreshed = await app.inject({
          method: 'POST',
          url: '/v1/auth/session/refresh',
          headers,
          payload: { refreshToken: logged.json().refreshToken },
        });

        expect(refreshed.statusCode).toBe(200);

        expect(
          (
            await app.inject({
              method: 'DELETE',
              url: '/v1/auth/session',
              headers: {
                ...headers,
                authorization: `Bearer ${refreshed.json().accessToken}`,
              },
            })
          ).statusCode,
        ).toBe(204);

        expect(
          (
            await app.inject({
              method: 'POST',
              url: '/v1/auth/session/refresh',
              headers,
              payload: { refreshToken: refreshed.json().refreshToken },
            })
          ).statusCode,
        ).toBe(401);
      } finally {
        await app.close();
        if (previous === undefined) delete process.env.CIRCLEUP_LOCAL;
        else process.env.CIRCLEUP_LOCAL = previous;
      }
    });

    it('uses HTTPS web cookies for refresh/logout without returning a refresh token in JSON', async () => {
      const certificates = testCertificates();

      const app = Fastify({
        https: { key: certificates.read('server-key.pem'), cert: certificates.read('server.pem') },
      });

      const { result } = await login();

      // Inject the established session boundary; refresh and logout still use real DB/service operations.
      register(app, {
        registration: {
          ready: async () => registration.ready(),
          issue: email => registration.issue(email),
          verify: async () => result,
          confirmCode: async () => {},
        },
        sessions,
        delivery: { send: async () => {} },
        webOrigin: 'https://localhost',
        session: (account, writer) => sessions.create(account, writer),
      });

      try {
        await app.listen({ host: '127.0.0.1', port: 0 });
        const address = app.server.address();
        if (!address || typeof address === 'string') throw new Error('Expected TCP listener');

        const call = (method: string, path: string, body?: object, cookie?: string) =>
          new Promise<{
            status: number;
            body: string;
            cookies: string[];
          }>((resolve, reject) => {
            const req = httpsRequest(
              {
                hostname: '127.0.0.1',
                port: address.port,
                method,
                path,
                ca: certificates.read('ca.pem'),
                headers: {
                  origin: 'https://localhost',
                  'x-circleup-client': 'web',
                  ...(body ? { 'content-type': 'application/json' } : {}),
                  ...(cookie ? { cookie } : {}),
                },
              },
              res => {
                let text = '';

                res.on('data', chunk => {
                  text += chunk;
                });

                res.on('end', () =>
                  resolve({
                    status: res.statusCode!,
                    body: text,
                    cookies: res.headers['set-cookie'] ?? [],
                  }),
                );
              },
            );

            req.on('error', reject);
            req.end(body ? JSON.stringify(body) : undefined);
          });

        const logged = await call('POST', '/v1/auth/otp/verify', {
          email: 'ana@example.test',
          code: '012345',
        });

        expect(logged.status).toBe(200);
        expect(JSON.parse(logged.body)).not.toHaveProperty('refreshToken');

        for (const cookie of logged.cookies) {
          expect(cookie).toContain('HttpOnly');
          expect(cookie).toContain('Secure');
          expect(cookie).toContain('SameSite=Strict');
        }

        const cookies = (values: string[]) => values.map(value => value.split(';')[0]).join('; ');

        const refreshed = await call(
          'POST',
          '/v1/auth/session/refresh',
          undefined,
          cookies(logged.cookies),
        );

        expect(refreshed.status).toBe(200);
        expect(JSON.parse(refreshed.body)).not.toHaveProperty('refreshToken');

        const loggedOut = await call(
          'DELETE',
          '/v1/auth/session',
          undefined,
          cookies(refreshed.cookies),
        );

        expect(loggedOut.status).toBe(204);

        expect(loggedOut.cookies.every(cookie => cookie.includes('Expires=Thu, 01 Jan 1970'))).toBe(
          true,
        );
      } finally {
        await app.close();
        rmSync(certificates.directory, { recursive: true, force: true });
      }
    }, 20_000);

    it('connects the real Groups client to Identity over mTLS and denies another trusted workload', async () => {
      const certificates = testCertificates();
      const { identity } = await login();

      const listener = await startEligibility(
        new EligibilityService(new PostgresEligibilityAccounts(pool), () => now),
        {
          host: '127.0.0.1',
          port: 0,
          credentials: grpc.ServerCredentials.createSsl(
            certificates.read('ca.pem'),
            [
              {
                private_key: certificates.read('server-key.pem'),
                cert_chain: certificates.read('server.pem'),
              },
            ],
            true,
          ),
          allowedClientFingerprint: certificates.groupsFingerprint,
        },
      );

      const app = Fastify();
      const target = `localhost:${listener.port}`;

      const credentials = (name: string) =>
        grpc.credentials.createSsl(
          certificates.read('ca.pem'),
          certificates.read(`${name}-key.pem`),
          certificates.read(`${name}.pem`),
        );

      try {
        const check = identityChecker(app, target, credentials('groups'), 'Asia/Kolkata');

        expect(
          await check(
            { id: identity.accountId, age: 99 },
            { min_age: 18, max_age: 90, revision: '7' },
          ),
        ).toMatchObject({ eligible: true });

        expect(
          await check(
            { id: identity.accountId, age: 1 },
            { min_age: 30, max_age: 90, revision: '8' },
          ),
        ).toMatchObject({ eligible: false });

        expect(
          await check({ id: randomUUID(), age: 25 }, { min_age: 18, max_age: 90, revision: '9' }),
        ).toMatchObject({ eligible: false });

        const denied = identityChecker(app, target, credentials('other'), 'UTC');

        await expect(
          denied({ id: identity.accountId, age: 25 }, { min_age: 18, max_age: 90, revision: '10' }),
        ).rejects.toMatchObject({ statusCode: 503 });

        const Client = grpc.makeGenericClientConstructor(
          eligibilityDefinition(),
          'EligibilityService',
        );

        const raw = new Client(target, credentials('groups'));

        try {
          await expect(
            new Promise((resolve, reject) =>
              raw.CheckJoinEligibility(
                {
                  userId: identity.accountId,
                  policyVersion: 'v1',
                  minimumAge: 18,
                  maximumAge: 90,
                  scopeTimeZone: 'Bad/Zone',
                },
                (error: grpc.ServiceError | null, value: unknown) =>
                  error ? reject(error) : resolve(value),
              ),
            ),
          ).rejects.toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
        } finally {
          raw.close();
        }
      } finally {
        await app.close();
        listener.server.forceShutdown();
        rmSync(certificates.directory, { recursive: true, force: true });
      }
    }, 20_000);
  },
);
