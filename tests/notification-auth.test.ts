import { expect, it, vi, afterEach } from 'vitest';
import Fastify from 'fastify';
import { register } from '../services/notifications/src/routes.js';

afterEach(() => { vi.unstubAllEnvs(); });

it('never downgrades a bad bearer credential to a development user', async () => {
  vi.stubEnv('CIRCLEUP_LOCAL','1');
  const app = Fastify();
  register(app);
  try {
    for (const suffix of ['', '/preferences','/devices/invalid','/invalid/read']) {
      const response = await app.inject({
        method:suffix ? 'PUT':'GET', url:'/v1/notifications'+suffix,
        headers:{authorization:'Bearer invalid'},
      });
      expect(response.statusCode).toBe(401);
    }
  } finally { await app.close(); }
});

it('rejects partial verification policy before accepting traffic', () => {
  vi.stubEnv('NOTIFICATIONS_TOKEN_ISSUER','issuer');
  vi.stubEnv('NOTIFICATIONS_PUBLIC_KEY_FILE',undefined);
  expect(() => register(Fastify())).toThrow('Incomplete Notifications verification policy');
});
