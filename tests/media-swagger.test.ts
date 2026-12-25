import { afterEach, expect, it, vi } from 'vitest';
import SwaggerParser from '@apidevtools/swagger-parser';
import { createService } from '../packages/server/index.js';
import { registerSwagger } from '../services/media/src/swagger.js';

afterEach(() => vi.unstubAllEnvs());

it('serves the current reservation and owned-policy contracts with local UI assets', async () => {
  vi.stubEnv('CIRCLEUP_LOCAL', '1');
  vi.stubEnv('NODE_ENV', 'test');
  const app = createService('media', registerSwagger);
  try {
    const spec = (await app.inject('/openapi.json')).json();
    expect(Object.keys(spec.paths)).toEqual(['/media/export', '/groups/{groupId}/photos', '/admin/policies/media',
      '/groups/{groupId}/photos/{photoId}/upload', '/groups/{groupId}/photos/{photoId}/complete', '/groups/{groupId}/photos/{photoId}', '/groups/{groupId}/photos/{photoId}/content']);
    expect(Object.keys(spec.paths['/admin/policies/media'])).toEqual(['get', 'put']);
    expect(Object.keys(spec.paths['/groups/{groupId}/photos'])).toEqual(['post','get']);
    expect(spec.servers).toEqual([{ url: '/v1', description: 'Local Media demo' }]);
    await SwaggerParser.validate(spec);
    for (const url of ['/docs', '/docs/swagger-ui.css', '/docs/swagger-ui-bundle.js', '/docs/swagger-ui-standalone-preset.js']) {
      expect((await app.inject(url)).statusCode).toBe(200);
    }
  } finally { await app.close(); }
});
