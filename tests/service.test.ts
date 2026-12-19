import { describe, expect, it } from 'vitest';
import { createService } from '../packages/server/index.js';
import { readFileSync } from 'node:fs';

const names = Object.keys(JSON.parse(readFileSync('packages/service-inventory.json', 'utf8')));
describe.each(names)('%s service', (name) => {
  it('exposes both private probes and returns 404 on unknown routes', async () => {
    process.env.CIRCLEUP_LOCAL = '1';
    const { register } = await import('../services/' + name + '/src/routes.ts');
    const app = createService(name, register);
    try {
      for (const url of ['/healthz', '/readyz']) {
        const response = await app.inject({ method: 'GET', url });
        // Identity cannot be ready until durable storage and delivery/session dependencies are configured.
        expect(response.statusCode).toBe(name === 'identity' && url === '/readyz' ? 503 : 200);
        expect(response.json().service).toBe(name);
      }
      expect((await app.inject('/unknown')).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
