// HTTP boundary tests use injected providers; PostgreSQL behavior is covered in the opt-in DB suite.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createService } from '../packages/server/index.js';
import { register, type IdentityDependencies } from '../services/identity/src/routes.js';
import { IdentityError } from '../services/identity/src/registration/errors.js';

afterEach(() => vi.unstubAllEnvs());

function setup(configured = true) {
  vi.stubEnv('CIRCLEUP_LOCAL', '1');
  vi.stubEnv('NODE_ENV', 'test');

  const dependencies: IdentityDependencies = {
    registration: {
      ready: vi.fn().mockResolvedValue(undefined),
      issue: vi.fn().mockResolvedValue({ issued: true, deliveryId: 'test-id', code: '012345', expiresAt: 1_300_000 }),
      verify: vi
        .fn()
        .mockResolvedValue({ accessToken: 'fixture-not-a-jwt', expiresIn: 0, tokenType: 'Bearer' }),
      confirmCode: vi.fn(),
    },
    delivery: { send: vi.fn().mockResolvedValue(undefined) },
    session: () => ({ accessToken: 'fixture-not-a-jwt', expiresIn: 0, tokenType: 'Bearer' }),
  };

  const app = createService('identity', app =>
    register(app, configured ? dependencies : undefined),
  );

  return { app, dependencies };
}

describe('Identity OTP HTTP contract', () => {
  it('returns only accepted:true and never the code or recipient', async () => {
    const { app, dependencies } = setup();

    try {
      const result = await app.inject({
        method: 'POST',
        url: '/v1/auth/otp/request',
        payload: { email: 'ana@example.org' },
      });

      expect(result.statusCode).toBe(202);
      expect(result.json()).toEqual({ accepted: true });

      expect(dependencies.delivery.send).toHaveBeenCalledWith({
        deliveryId: 'test-id',
        recipient: 'ana@example.org',
        code: '012345',
        expiresAt: 1_300_000,
      });
    } finally {
      await app.close();
    }
  });

  it.each([
    ['/v1/auth/otp/request', {}],
    ['/v1/auth/otp/request', { email: 'not-an-email' }],
    ['/v1/auth/otp/request', { email: 'ana@example.org', extra: 'unexpected' }],
    ['/v1/auth/otp/verify', { email: 'ana@example.org', code: '12345' }],
    ['/v1/auth/otp/verify', { email: 'ana@example.org', code: '012345', profile: {} }],
  ])('rejects invalid input to %s', async (url, payload) => {
    const { app, dependencies } = setup();

    try {
      const response = await app.inject({ method: 'POST', url, payload });
      expect(response.statusCode).toBe(400);
      expect(response.headers['content-type']).toContain('application/problem+json');
      expect(response.json()).toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
      expect(dependencies.registration.issue).not.toHaveBeenCalled();
      expect(dependencies.registration.verify).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('returns a bounded retry delay on cooldown and does not send', async () => {
    const { app, dependencies } = setup();

    vi.mocked(dependencies.registration.issue).mockResolvedValue({
      issued: false,
      reason: 'RESEND_COOLDOWN',
      retryAfterMs: 1501,
    });

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/auth/otp/request',
        payload: { email: 'ana@example.org' },
      });

      expect(response.statusCode).toBe(429);
      expect(response.headers['retry-after']).toBe('2');
      expect(dependencies.delivery.send).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('returns the session boundary response without exposing DOB or verified contact', async () => {
    const { app } = setup();

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/auth/otp/verify',
        payload: { email: 'ana@example.org', code: '012345' },
      });

      expect(response.statusCode).toBe(200);

      expect(response.json()).toEqual({
        accessToken: 'fixture-not-a-jwt',
        expiresIn: 0,
        tokenType: 'Bearer',
      });
    } finally {
      await app.close();
    }
  });

  it.each([401, 403])('maps expected domain failure %i into Problem JSON', async status => {
    const { app, dependencies } = setup();

    vi.mocked(dependencies.registration.verify).mockRejectedValue(
      new IdentityError(status, 'TEST_DENIAL', 'Denied'),
    );

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/auth/otp/verify',
        payload: { email: 'ana@example.org', code: '012345' },
      });

      expect(response.statusCode).toBe(status);

      expect(response.json()).toMatchObject({
        status,
        code: 'TEST_DENIAL',
        requestId: expect.any(String),
      });
    } finally {
      await app.close();
    }
  });

  it('does not expose delivery/database failure details', async () => {
    const { app, dependencies } = setup();

    try {
      for (const failure of ['delivery', 'database']) {
        if (failure === 'delivery')
          vi.mocked(dependencies.delivery.send).mockRejectedValue(new Error('private password'));
        else
          vi.mocked(dependencies.registration.issue).mockRejectedValue(
            new Error('private password'),
          );

        const response = await app.inject({
          method: 'POST',
          url: '/v1/auth/otp/request',
          payload: { email: 'ana@example.org' },
        });

        expect(response.statusCode).toBe(503);
        expect(response.body).not.toContain('private');
      }
    } finally {
      await app.close();
    }
  });

  it('fails closed for absent dependencies and admin MFA, and reports readiness', async () => {
    const { app, dependencies } = setup();
    const absent = setup(false).app;

    try {
      expect((await absent.inject('/readyz')).statusCode).toBe(503);
      expect((await absent.inject('/healthz')).statusCode).toBe(200);

      expect(
        (
          await absent.inject({
            method: 'POST',
            url: '/v1/auth/otp/request',
            payload: { email: 'ana@example.org' },
          })
        ).statusCode,
      ).toBe(503);

      expect((await app.inject('/readyz')).statusCode).toBe(200);
      vi.mocked(dependencies.registration.ready).mockRejectedValue(new Error('private database'));
      expect((await app.inject('/readyz?probe=1')).statusCode).toBe(503);

      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/v1/auth/otp/verify',
            payload: { email: 'ana@example.org', code: '012345', admin: true },
          })
        ).statusCode,
      ).toBe(503);

      expect(dependencies.registration.verify).not.toHaveBeenCalled();
    } finally {
      await app.close();
      await absent.close();
    }
  });
});
