import { describe, expect, it, vi } from 'vitest';
import { createService } from '../packages/server/index.js';
import { readFileSync } from 'node:fs';

const names = Object.keys(JSON.parse(readFileSync('packages/service-inventory.json', 'utf8')));
describe.each(names)('%s service', (name) => {
  // Windows may need extra time for cold TypeScript and schema loading.
  it('exposes both private probes and returns 404 on unknown routes', async () => {
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('DATABASE_URL', '');
    vi.stubEnv('LOCATION_DATABASE_URL', '');
    vi.stubEnv('EXPENSES_DATABASE_URL', '');
    vi.stubEnv('CALLS_DATABASE_URL', '');
    vi.stubEnv('ADMIN_DATABASE_URL', '');
    const { register } = await import('../services/' + name + '/src/routes.ts');
    const app = createService(name, register);
    try {
      for (const url of ['/healthz', '/readyz']) {
        const response = await app.inject({ method: 'GET', url });
        // Liveness remains independent of the database. Readiness must fail closed.
        if (['groups', 'location', 'calls', 'admin'].includes(name) && url === '/readyz') {
          expect(response.statusCode).toBe(503);
          expect(response.json().status).toBe('unavailable');
          continue;
        }
        if (name === 'expenses' && url === '/readyz') {
          expect(response.statusCode).toBe(503);
          expect(response.headers['content-type']).toContain('application/problem+json');
          expect(response.json()).toMatchObject({ status: 503, code: 'EXPENSES_UNAVAILABLE' });
          continue;
        }
        // Identity, Media and Events require configured providers before reporting readiness.
        expect(response.statusCode).toBe(['identity', 'media', 'events'].includes(name) && url === '/readyz' ? 503 : 200);
        expect(response.json().service).toBe(name);
      }
      expect((await app.inject('/unknown')).statusCode).toBe(404);
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  }, 15_000);
});
