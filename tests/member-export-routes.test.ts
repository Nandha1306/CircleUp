import type { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createService } from '../packages/server/index.js';
import { IdentityError } from '../services/identity/src/registration/errors.js';
import { register as registerIdentity } from '../services/identity/src/routes.js';
import { register as registerGroups } from '../services/groups/src/routes.js';
import { register as registerLocation } from '../services/location/src/routes.js';
import { register as registerMedia } from '../services/media/src/routes.js';
import { demoAccess } from '../services/media/src/demo.js';
import { register as registerNotifications } from '../services/notifications/src/routes.js';
import { register as registerExpenses } from '../services/expenses/src/routes.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

// Calls and Events are skipped here because their register() functions return early
// without registering export routes unless CALLS_DATABASE_URL (Calls) or a real pool,
// membership peer and member JWT verifier config (Events) are supplied.
describe('member export routes reject unauthenticated callers with 401', () => {
  it('identity GET /v1/auth/export returns 401 and no-store', async () => {
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    const app = createService('identity', instance =>
      registerIdentity(instance, {
        webOrigin: 'https://web.example.test',
        registration: { ready: async () => {}, verify: async () => { throw new Error('unused'); }, issue: async () => { throw new Error('unused'); } } as never,
        delivery: { send: async () => true } as never,
        session: async () => { throw new Error('unused'); },
        sessions: {
          authenticate: async () => {
            throw new IdentityError(401, 'INVALID_SESSION', 'Session required');
          },
          authenticateWaiting: async () => {
            throw new IdentityError(401, 'INVALID_SESSION', 'Session required');
          },
          create: async () => { throw new Error('unused'); },
          refresh: async () => { throw new Error('unused'); },
          logout: async () => {},
          ready: async () => {},
        } as never,
        pool: {} as Pool,
      }),
    );

    try {
      const response = await app.inject({
        method: 'GET',
        url: '/v1/auth/export',
        headers: { 'x-circleup-client': 'mobile' },
      });

      expect(response.statusCode).toBe(401);
      expect(response.headers['cache-control']).toBe('no-store');
    } finally {
      await app.close();
    }
  });

  it('groups GET /v1/groups/export returns 401 without a bearer token', async () => {
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('MEMBER_JWT_PUBLIC_KEY_FILE', '');
    const app = createService('groups', registerGroups);

    try {
      const response = await app.inject({ method: 'GET', url: '/v1/groups/export' });

      expect(response.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('location GET /v1/location/export returns 401 and no-store', async () => {
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('LOCATION_DATABASE_URL', '');
    vi.stubEnv('MEMBER_JWT_PUBLIC_KEY_FILE', '');
    const app = createService('location', registerLocation);

    try {
      const response = await app.inject({ method: 'GET', url: '/v1/location/export' });

      expect(response.statusCode).toBe(401);
      expect(response.headers['cache-control']).toBe('no-store');
    } finally {
      await app.close();
    }
  });

  it('media GET /v1/media/export returns 401 and no-store', async () => {
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('NODE_ENV', 'test');
    const app = createService('media', instance =>
      registerMedia(instance, {
        store: { ready: async () => {} } as never,
        policies: {} as never,
        access: { ...demoAccess },
        pool: {} as Pool,
      }),
    );

    try {
      const response = await app.inject({ method: 'GET', url: '/v1/media/export' });

      expect(response.statusCode).toBe(401);
      expect(response.headers['cache-control']).toBe('no-store');
    } finally {
      await app.close();
    }
  });

  it('notifications GET /v1/notifications/export returns 401 and no-store', async () => {
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('NODE_ENV', 'test');
    const app = createService('notifications', registerNotifications);

    try {
      const response = await app.inject({
        method: 'GET',
        url: '/v1/notifications/export',
        // Local mode accepts a missing header as the demo user, but never a bad token.
        headers: { authorization: 'Bearer invalid' },
      });

      expect(response.statusCode).toBe(401);
      expect(response.headers['cache-control']).toBe('no-store');
    } finally {
      await app.close();
    }
  });

  it('expenses GET /v1/expenses/export returns 401 and no-store', async () => {
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('NODE_ENV', 'test');
    const app = createService('expenses', instance =>
      registerExpenses(instance, {
        authenticate: () => undefined,
        membership: async () => ({
          active: false,
          groupFeaturesAvailable: false,
          role: 0,
          currency: 'INR',
          region: 'IN',
        }),
      }),
    );

    try {
      const response = await app.inject({ method: 'GET', url: '/v1/expenses/export' });

      expect(response.statusCode).toBe(401);
      expect(response.headers['cache-control']).toBe('no-store');
    } finally {
      await app.close();
    }
  });
});
