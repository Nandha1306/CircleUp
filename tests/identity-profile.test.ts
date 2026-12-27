import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { register } from '../services/identity/src/routes.js';
import { ProfileService } from '../services/identity/src/profile.js';
import { IdentityError } from '../services/identity/src/registration/errors.js';

function setup() {
  const profile = {
    id: 'authenticated-account', email: 'ana@example.test',
    displayName: 'Ana', region: 'IN', dateOfBirthLocked: true as const,
    teacher: false,
  };
  const repository = {
    find: vi.fn().mockResolvedValue(profile),
    rename: vi.fn().mockImplementation(async (_id, displayName) => ({ ...profile, displayName })),
  };
  const sessions = {
    ready: vi.fn(), create: vi.fn(), refresh: vi.fn(), logout: vi.fn(),
    authenticateWaiting: vi.fn(),
    authenticate: vi.fn().mockResolvedValue({ accountId: profile.id, sessionId: 'login', email: profile.email }),
  };
  const app = Fastify();
  register(app, {
    registration: { ready: vi.fn(), issue: vi.fn(), verify: vi.fn(), confirmCode: vi.fn() },
    sessions, session: vi.fn(), delivery: { send: vi.fn() },
    webOrigin: 'https://web.example', profile: new ProfileService(repository),
  });
  const headers = { 'x-circleup-client': 'mobile', authorization: 'Bearer credential' };
  return { app, repository, sessions, headers, profile };
}

describe('self profile and immutable registration fields', () => {
  it('selects the account from the live session and prevents caching', async () => {
    const { app, repository, sessions, headers, profile } = setup();
    try {
      const result = await app.inject({ url: '/v1/auth/profile', headers });
      expect(result.statusCode).toBe(200);
      expect(result.json()).toEqual(profile);
      expect(result.headers['cache-control']).toBe('no-store');
      expect(sessions.authenticate).toHaveBeenCalledWith('credential');
      expect(repository.find).toHaveBeenCalledWith(profile.id);
      expect(result.body).not.toContain('dateOfBirth"');
    } finally { await app.close(); }
  });

  it('trims an allowed rename and rejects locked or authority fields before storage', async () => {
    const { app, repository, headers, profile } = setup();
    try {
      const result = await app.inject({
        method: 'PATCH', url: '/v1/auth/profile', headers, payload: { displayName: '  New name  ' },
      });
      expect(result.statusCode).toBe(200);
      expect(repository.rename).toHaveBeenCalledWith(profile.id, 'New name');
      for (const key of ['dateOfBirth', 'email', 'region', 'id', 'userType', 'consentVersion']) {
        const denied = await app.inject({
          method: 'PATCH', url: '/v1/auth/profile', headers,
          payload: { displayName: 'Another name', [key]: 'replacement' },
        });
        expect(denied.statusCode).toBe(400);
      }
      expect(repository.rename).toHaveBeenCalledTimes(1);
    } finally { await app.close(); }
  });

  it.each([{}, { displayName: '' }, { displayName: '   ' }, { displayName: 'x'.repeat(81) }])(
    'rejects invalid profile updates: %j', async payload => {
      const { app, repository, headers } = setup();
      try {
        expect((await app.inject({ method: 'PATCH', url: '/v1/auth/profile', headers, payload })).statusCode).toBe(400);
        expect(repository.rename).not.toHaveBeenCalled();
      } finally { await app.close(); }
    },
  );

  it('rejects revoked sessions before reading or changing the profile', async () => {
    const { app, repository, sessions, headers } = setup();
    sessions.authenticate.mockRejectedValue(new IdentityError(401, 'INVALID_SESSION', 'Session unavailable'));
    try {
      for (const method of ['GET', 'PATCH'] as const) {
        const result = await app.inject({
          method, url: '/v1/auth/profile', headers,
          ...(method === 'PATCH' ? { payload: { displayName: 'Denied' } } : {}),
        });
        expect(result.statusCode).toBe(401);
      }
      expect(repository.find).not.toHaveBeenCalled();
      expect(repository.rename).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('uses protected web cookies and rejects a foreign origin or missing credential', async () => {
    const { app, sessions } = setup();
    try {
      const headers = {
        origin: 'https://web.example', 'x-circleup-client': 'web', cookie: 'circleup_access=web-credential',
      };
      expect((await app.inject({ url: '/v1/auth/profile', headers })).statusCode).toBe(200);
      expect(sessions.authenticate).toHaveBeenCalledWith('web-credential');
      const sameOrigin = {
        'x-circleup-client': 'web', cookie: headers.cookie, 'sec-fetch-site': 'same-origin',
      };
      expect((await app.inject({ url: '/v1/auth/profile', headers: sameOrigin })).statusCode).toBe(200);
      expect((await app.inject({ url: '/v1/auth/profile', headers: {
        ...sameOrigin, 'sec-fetch-site': 'cross-site',
      } })).statusCode).toBe(403);
      expect((await app.inject({ method: 'PATCH', url: '/v1/auth/profile', headers: sameOrigin,
        payload: { displayName: 'No origin write' },
      })).statusCode).toBe(403);
      expect((await app.inject({ url: '/v1/auth/profile', headers: { ...headers, origin: 'https://evil.example' } })).statusCode).toBe(403);
      expect((await app.inject({ url: '/v1/auth/profile', headers: { ...headers, cookie: '' } })).statusCode).toBe(401);
      const preflight = await app.inject({ method: 'OPTIONS', url: '/v1/auth/profile', headers: {
        origin: headers.origin, 'access-control-request-method': 'PATCH',
      } });
      expect(preflight.headers['access-control-allow-methods']).toContain('PATCH');
      const policyPreflight = await app.inject({ method: 'OPTIONS', url: '/v1/admin/policies/identity', headers: {
        origin: headers.origin, 'access-control-request-method': 'PUT',
        'access-control-request-headers': 'authorization,if-match,idempotency-key',
      } });
      expect(policyPreflight.headers['access-control-allow-methods']).toContain('PUT');
      expect(String(policyPreflight.headers['access-control-allow-headers']).toLowerCase()).toContain('if-match');
    } finally { await app.close(); }
  });

  it('fails closed when a profile provider is absent or the account no longer exists', async () => {
    const absent = Fastify();
    register(absent);
    const { app, repository, headers } = setup();
    repository.find.mockResolvedValue(undefined);
    try {
      expect((await absent.inject('/v1/auth/profile')).statusCode).toBe(503);
      expect((await app.inject({ url: '/v1/auth/profile', headers })).statusCode).toBe(401);
    } finally { await Promise.all([app.close(), absent.close()]); }
  });
});
