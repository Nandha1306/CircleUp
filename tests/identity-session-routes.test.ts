import { describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { register } from '../services/identity/src/routes.js';
import { IdentityError } from '../services/identity/src/registration/errors.js';

/** Isolate transport validation; durable behavior is tested separately against PostgreSQL. */
function setup() {
  const result = {
    accessToken: 'signed-access-fixture', refreshToken: 'R'.repeat(43),
    expiresIn: 900, refreshExpiresIn: 1200, tokenType: 'Bearer' as const,
  };
  const sessions = {
    ready: vi.fn().mockResolvedValue(undefined),
    create: vi.fn().mockResolvedValue(result),
    refresh: vi.fn().mockResolvedValue(result),
    authenticateWaiting: vi.fn(),
    authenticate: vi.fn(),
    logout: vi.fn().mockResolvedValue(undefined),
  };
  const registration = {
    ready: vi.fn().mockResolvedValue(undefined),
    issue: vi.fn(),
    verify: vi.fn().mockResolvedValue(result),
    confirmCode: vi.fn(),
  };
  const app = Fastify();
  register(app, {
    registration, sessions, webOrigin: 'https://web.example',
    session: sessions.create, delivery: { send: vi.fn() },
  });
  return { app, sessions, registration, result };
}

describe('session HTTP request protection', () => {
  it.each([
    {},
    { 'x-circleup-client': 'web' },
    { 'x-circleup-client': 'web', origin: 'https://evil.example' },
    { 'x-circleup-client': 'mobile', origin: 'https://web.example' },
    { 'x-circleup-client': 'mobile', cookie: 'circleup_refresh=credential' },
  ])('rejects an invalid client context before credential rotation: %j', async (headers) => {
    const { app, sessions } = setup();
    try {
      expect((await app.inject({ method: 'POST', url: '/v1/auth/session/refresh', headers })).statusCode).toBe(403);
      expect(sessions.refresh).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('accepts cookie-only web refresh, strips internal metadata and scopes cookie expiry', async () => {
    const { app, result, sessions } = setup();
    try {
      const response = await app.inject({ method: 'POST', url: '/v1/auth/session/refresh', headers: {
        'x-circleup-client': 'web', origin: 'https://web.example', cookie: `circleup_refresh=${result.refreshToken}`,
      } });
      expect(response.statusCode).toBe(200);
      expect(sessions.refresh).toHaveBeenCalledWith(result.refreshToken, expect.any(String));
      expect(response.json()).toEqual({ accessToken: result.accessToken, expiresIn: 900, tokenType: 'Bearer' });
      const cookies = response.headers['set-cookie'] as string[];
      expect(cookies[0]).toContain('Path=/v1;');
      expect(cookies[1]).toContain('Path=/v1/auth/session;');
      expect(cookies[1]).toContain('Max-Age=1200;');
      expect(response.headers['cache-control']).toBe('no-store');
    } finally { await app.close(); }
  });

  it('rejects mixed web body/cookie refresh and clears cookies on committed replay denial', async () => {
    const { app, result, sessions } = setup();
    const headers = {
      'x-circleup-client': 'web', origin: 'https://web.example', cookie: `circleup_refresh=${result.refreshToken}`,
    };
    try {
      expect((await app.inject({ method: 'POST', url: '/v1/auth/session/refresh', headers,
        payload: { refreshToken: result.refreshToken } })).statusCode).toBe(400);
      expect(sessions.refresh).not.toHaveBeenCalled();
      sessions.refresh.mockRejectedValue(new IdentityError(401, 'INVALID_SESSION', 'Session unavailable'));
      const denied = await app.inject({ method: 'POST', url: '/v1/auth/session/refresh', headers });
      expect(denied.statusCode).toBe(401);
      expect(denied.headers['set-cookie']).toHaveLength(2);
    } finally { await app.close(); }
  });

  it('returns mobile credentials without cookies or internal expiry metadata', async () => {
    const { app, result } = setup();
    try {
      const response = await app.inject({ method: 'POST', url: '/v1/auth/session/refresh',
        headers: { 'x-circleup-client': 'mobile' }, payload: { refreshToken: result.refreshToken } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        accessToken: result.accessToken, refreshToken: result.refreshToken, expiresIn: 900, tokenType: 'Bearer',
      });
      expect(response.headers['set-cookie']).toBeUndefined();
    } finally { await app.close(); }
  });

  it('uses cookie logout for web and Bearer logout for mobile; never accepts both', async () => {
    const { app, sessions } = setup();
    try {
      const mobile = await app.inject({ method: 'DELETE', url: '/v1/auth/session', headers: {
        'x-circleup-client': 'mobile', authorization: 'Bearer mobile-access',
      } });
      expect(mobile.statusCode).toBe(204);
      expect(sessions.logout).toHaveBeenCalledWith('mobile-access', expect.any(String));
      const web = await app.inject({ method: 'DELETE', url: '/v1/auth/session', headers: {
        'x-circleup-client': 'web', origin: 'https://web.example', cookie: 'circleup_access=web-access',
      } });
      expect(web.statusCode).toBe(204);
      expect(sessions.logout).toHaveBeenCalledWith('web-access', expect.any(String));
      expect(web.headers['set-cookie']).toHaveLength(2);
      expect((await app.inject({ method: 'DELETE', url: '/v1/auth/session', headers: {
        'x-circleup-client': 'web', origin: 'https://web.example', cookie: 'circleup_access=web-access',
        authorization: 'Bearer conflicting',
      } })).statusCode).toBe(400);
    } finally { await app.close(); }
  });

  it('does not call signup before browser request protection passes', async () => {
    const { app, registration } = setup();
    try {
      expect((await app.inject({ method: 'POST', url: '/v1/auth/otp/verify',
        payload: { email: 'ana@example.test', code: '012345' } })).statusCode).toBe(403);
      expect(registration.verify).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
});
