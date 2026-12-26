// Opt-in tests use a dedicated database and unique emails; no shared tables are truncated.
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createIdentityPool } from '../services/identity/src/registration/database.js';
import { migrateIdentity } from '../services/identity/src/registration/migrate.js';
import { IdentityError } from '../services/identity/src/registration/errors.js';
import { PostgresRegistrationRepository } from '../services/identity/src/registration/repository.js';
import { RegistrationService } from '../services/identity/src/registration/service.js';
import type { RegistrationProfile } from '../services/identity/src/registration/types.js';
import { createService } from '../packages/server/index.js';
import { FakeOtpMailbox } from '../services/identity/src/otp-delivery.js';
import { register } from '../services/identity/src/routes.js';

describe.skipIf(process.env.IDENTITY_DB_TEST !== '1')('durable Identity registration', () => {
  // A skipped test must not require connection configuration just to import the file.
  let pool: ReturnType<typeof createIdentityPool>;
  const emails: string[] = [];
  const secret = randomBytes(32);

  const email = () => {
    const value = `${randomUUID()}@example.org`;
    emails.push(value);
    return value;
  };

  const profile: RegistrationProfile = {
    displayName: 'Ana',
    dateOfBirth: '2000-01-01',
    region: 'IN',
    consentVersion: 'v1',
  };

  const session = () => ({
    accessToken: 'test-fixture-not-a-jwt',
    expiresIn: 0,
    tokenType: 'Bearer' as const,
  });

  const options = { now: () => Date.parse('2026-12-18T00:00:00Z'), generateCode: () => '012345' };

  const store = () =>
    new RegistrationService(new PostgresRegistrationRepository(pool), secret, options);

  beforeAll(async () => {
    pool = createIdentityPool();
    await migrateIdentity(pool);
    await migrateIdentity(pool);
    await store().ready();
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

  it('persists only a digest, survives a new store instance and consumes once', async () => {
    const user = email();
    expect(await store().issue(user)).toMatchObject({ issued: true, code: '012345' });

    const row = (await pool.query('SELECT * FROM identity.email_challenges WHERE email=$1', [user]))
      .rows[0];

    expect(row.digest).toBeInstanceOf(Buffer);
    expect(row.digest.length).toBe(32);
    expect(row).not.toHaveProperty('code');
    expect(await store().verify(user, '012345', profile, session)).toEqual(session());

    await expect(store().verify(user, '012345', undefined, session)).rejects.toMatchObject({
      status: 401,
    });
  });

  it('uses the saved challenge UUID and rejects a superseded or consumed delivery', async () => {
    const user = email();
    let now = options.now();
    const codes = ['123456', '234567'];
    const service = new RegistrationService(new PostgresRegistrationRepository(pool), secret, {
      now: () => now,
      generateCode: () => codes.shift()!,
    });
    const first = await service.issue(user);
    if (!first.issued) throw Error('Expected initial issuance');
    expect(await service.canDeliver(user, first.deliveryId)).toBe(true);
    now += 60_000;
    const second = await service.issue(user);
    if (!second.issued) throw Error('Expected replacement');
    expect(second.deliveryId).not.toBe(first.deliveryId);
    expect(await service.canDeliver(user, first.deliveryId)).toBe(false);
    expect(await service.canDeliver(user, second.deliveryId)).toBe(true);
    await service.verify(user, second.code, profile, session);
    expect(await service.canDeliver(user, second.deliveryId)).toBe(false);
  });

  it('serializes simultaneous requests and admits only one successful verification', async () => {
    const user = email();
    const issues = await Promise.all(Array.from({ length: 8 }, () => store().issue(user)));
    expect(issues.filter(result => result.issued)).toHaveLength(1);

    const outcomes = await Promise.allSettled(
      Array.from({ length: 8 }, () => store().verify(user, '012345', profile, session)),
    );

    expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1);

    expect(
      (await pool.query('SELECT id FROM identity.accounts WHERE email=$1', [user])).rowCount,
    ).toBe(1);
  });

  it('commits failed attempts and locks after five even across store restarts', async () => {
    const user = email();
    await store().issue(user);
    for (let i = 0; i < 5; i++)
      await expect(store().verify(user, '999999', profile, session)).rejects.toMatchObject({
        status: 401,
      });

    expect(
      (
        await pool.query('SELECT failed_attempts FROM identity.email_challenges WHERE email=$1', [
          user,
        ])
      ).rows[0].failed_attempts,
    ).toBe(5);

    await expect(store().verify(user, '012345', profile, session)).rejects.toBeInstanceOf(
      IdentityError,
    );
  });

  it('rejects an exact-expiry code without creating an account', async () => {
    const user = email();
    await store().issue(user);

    const expired = new RegistrationService(new PostgresRegistrationRepository(pool), secret, {
      ...options,
      now: () => options.now() + 300_000,
    });

    await expect(expired.verify(user, '012345', profile, session)).rejects.toMatchObject({
      status: 401,
    });

    expect(
      (await pool.query('SELECT id FROM identity.accounts WHERE email=$1', [user])).rowCount,
    ).toBe(0);
  });

  it.each([
    ['2008-12-19', 403],
    ['1935-12-18', 403],
    ['2000-02-30', 400],
    ['2026-12-19', 400],
  ])('rejects invalid registration DOB %s without consuming the code', async (dob, status) => {
    const user = email();
    await store().issue(user);

    await expect(
      store().verify(user, '012345', { ...profile, dateOfBirth: dob }, session),
    ).rejects.toMatchObject({ status });

    expect(
      (await pool.query('SELECT id FROM identity.accounts WHERE email=$1', [user])).rowCount,
    ).toBe(0);

    expect(
      (await pool.query('SELECT consumed FROM identity.email_challenges WHERE email=$1', [user]))
        .rows[0].consumed,
    ).toBe(false);
  });

  it('uses UTC midnight and accepts exact minimum/maximum ages', async () => {
    for (const dob of ['2008-12-18', '1936-12-18']) {
      const user = email();

      const early = new RegistrationService(new PostgresRegistrationRepository(pool), secret, {
        ...options,
        now: () => Date.parse('2026-12-17T23:59:59Z'),
      });

      await early.issue(user);
      if (dob === '2008-12-18')
        await expect(
          early.verify(user, '012345', { ...profile, dateOfBirth: dob }, session),
        ).rejects.toMatchObject({ status: 403 });

      expect(
        await store().verify(user, '012345', { ...profile, dateOfBirth: dob }, session),
      ).toEqual(session());
    }
  });

  it('requires profile for signup, but lets existing members sign in without changing their profile', async () => {
    const user = email();
    await store().issue(user);

    await expect(store().verify(user, '012345', undefined, session)).rejects.toMatchObject({
      status: 400,
    });

    await store().verify(user, '012345', profile, session);

    const later = new RegistrationService(new PostgresRegistrationRepository(pool), secret, {
      now: () => options.now() + 60_000,
      generateCode: () => '654321',
    });

    await later.issue(user);
    let seen: unknown;

    await later.verify(user, '654321', undefined, account => {
      seen = account;
      return session();
    });

    expect(seen).toMatchObject({ email: user, emailVerified: true });
    expect(seen).not.toHaveProperty('dateOfBirth');
  });

  it('rolls back account and consumption when the session boundary fails', async () => {
    const user = email();
    await store().issue(user);

    await expect(
      store().verify(user, '012345', profile, () => {
        throw new Error('Session unavailable');
      }),
    ).rejects.toThrow('Session unavailable');

    expect(
      (await pool.query('SELECT id FROM identity.accounts WHERE email=$1', [user])).rowCount,
    ).toBe(0);

    expect(await store().verify(user, '012345', profile, session)).toEqual(session());
  });

  it('replaces a challenge after cooldown without accepting the old digits', async () => {
    const user = email();
    await store().issue(user);

    const later = new RegistrationService(new PostgresRegistrationRepository(pool), secret, {
      now: () => options.now() + 60_000,
      generateCode: () => '654321',
    });

    await later.issue(user);

    await expect(later.verify(user, '012345', profile, session)).rejects.toMatchObject({
      status: 401,
    });

    expect(await later.verify(user, '654321', profile, session)).toEqual(session());
  });

  it('completes HTTP request → PostgreSQL → fake mailbox → verify and matches the outward request for existing/new users', async () => {
    const user = email();
    const existingLocal = process.env.CIRCLEUP_LOCAL;
    process.env.CIRCLEUP_LOCAL = '1';
    const mailbox = new FakeOtpMailbox();
    let httpTime = options.now();
    const codes = ['012345', '654321', '234567'];

    const registration = new RegistrationService(new PostgresRegistrationRepository(pool), secret, {
      now: () => httpTime,
      generateCode: () => codes.shift()!,
    });

    const app = createService('identity', app =>
      register(app, { registration, delivery: mailbox, session }),
    );

    try {
      const requested = await app.inject({
        method: 'POST',
        url: '/v1/auth/otp/request',
        payload: { email: user },
      });

      expect(requested.statusCode).toBe(202);
      expect(requested.json()).toEqual({ accepted: true });
      const code = mailbox.read(user)[0].code;

      const verified = await app.inject({
        method: 'POST',
        url: '/v1/auth/otp/verify',
        payload: { email: user, code, profile },
      });

      expect(verified.statusCode).toBe(200);
      expect(verified.json()).toEqual(session());

      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/v1/auth/otp/verify',
            payload: { email: user, code, profile },
          })
        ).statusCode,
      ).toBe(401);

      // Existing/new email requests have the same outward reply under equivalent cooldown conditions.
      expect((await app.inject('/readyz')).statusCode).toBe(200);
      httpTime += 60_000;

      const existing = await app.inject({
        method: 'POST',
        url: '/v1/auth/otp/request',
        payload: { email: user },
      });

      expect(existing.statusCode).toBe(202);
      expect(existing.json()).toEqual(requested.json());

      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/v1/auth/otp/verify',
            payload: { email: user, code: mailbox.read(user)[1].code },
          })
        ).statusCode,
      ).toBe(200);

      const other = email();

      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/v1/auth/otp/request',
            payload: { email: other },
          })
        ).json(),
      ).toEqual(requested.json());
    } finally {
      await app.close();
      mailbox.clear();
      if (existingLocal === undefined) delete process.env.CIRCLEUP_LOCAL;
      else process.env.CIRCLEUP_LOCAL = existingLocal;
    }
    // Real connection/query work can exceed the unit-test default on a busy Docker workstation.
  }, 15_000);
});
