import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { FastifyInstance } from 'fastify';
import { assertLocalDemo, demoAdminToken, demoGroup, demoToken } from './demo.js';

// Serve pinned local assets; the browser never needs a third-party CDN.
export function registerSwagger(app: FastifyInstance) {
  assertLocalDemo();
  const require = createRequire(import.meta.url);
  const spec = JSON.parse(readFileSync('docs v2/openapi.json', 'utf8'));
  const path = '/groups/{groupId}/photos';
  const reservation = spec.paths[path].post;

  spec.info = {
    ...spec.info,
    title: 'CircleUp Media · MO-A03 local demo',
    description: `Real PostgreSQL policy, reservations, configured private storage and completion outbox; local Identity/Groups fixtures unless a membership peer is configured. Group: ${demoGroup}. Member token: ${demoToken}. Admin token: ${demoAdminToken}. Enable policy, reserve exact bytes, PUT with Upload-Token, then complete with Idempotency-Key. Grants expire after 15 minutes. Valkey delivery needs its provider configuration; MO-A04 worker processes images separately; approved content requires fresh membership.`,
  };

  spec.servers = [{ url: '/v1', description: 'Local Media demo' }];
  const photo = '/groups/{groupId}/photos/{photoId}';

  spec.paths = {
    '/media/export': spec.paths['/media/export'],
    [path]: { post: reservation, get: spec.paths[path].get },
    '/admin/policies/media': spec.paths['/admin/policies/media'],
    [`${photo}/upload`]: spec.paths[`${photo}/upload`],
    [`${photo}/complete`]: spec.paths[`${photo}/complete`],
    [photo]: spec.paths[photo],
    [`${photo}/content`]: spec.paths[`${photo}/content`],
  };

  // Keep only security schemes used by this demo to avoid unrelated inputs.
  spec.components.securitySchemes = {
    bearerAuth: spec.components.securitySchemes.bearerAuth,
    adminBearer: spec.components.securitySchemes.adminBearer,
  };

  app.get('/openapi.json', () => spec);

  for (const [file, mime] of [
    ['swagger-ui.css', 'text/css'],
    ['swagger-ui-bundle.js', 'application/javascript'],
    ['swagger-ui-standalone-preset.js', 'application/javascript'],
  ]) {
    const contents = readFileSync(require.resolve(`swagger-ui-dist/${file}`));
    app.get(`/docs/${file}`, async (_request, reply) => reply.type(mime).send(contents));
  }

  app.get('/docs', async (_request, reply) =>
    reply.type('text/html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>CircleUp Media MO-A03</title>
<link rel="stylesheet" href="/docs/swagger-ui.css"></head><body>
<div id="swagger-ui"></div><script src="/docs/swagger-ui-bundle.js"></script>
<script>SwaggerUIBundle({url:'/openapi.json',dom_id:'#swagger-ui',persistAuthorization:false,validatorUrl:null});</script>
</body></html>`),
  );
}
