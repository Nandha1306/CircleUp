import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { FastifyInstance } from 'fastify';

/** Serve only the Events operations in the shared OpenAPI contract. */
export function registerDocs(app: FastifyInstance) {
  const spec = JSON.parse(readFileSync('docs v2/openapi.json', 'utf8'));
  spec.servers = [{ url: '/v1' }];
  spec.info.title = 'CircleUp Events';
  delete spec.components.parameters.Cursor.example;
  spec.paths = Object.fromEntries(Object.entries(spec.paths).filter(([path]) =>
    path === '/events/export' || /^\/groups\/\{groupId\}\/events(?:\/\{eventId\}(?:\/(?:rsvp|call|announce|cancel))?)?$/.test(path) || /^\/groups\/\{groupId\}\/polls(?:\/\{pollId\}(?:\/(?:vote|close))?)?$/.test(path)));
  app.get('/docs/openapi.json', async () => spec);
  const localRequire = createRequire(import.meta.url);
  for (const file of ['swagger-ui.css', 'swagger-ui-bundle.js']) {
    const asset = readFileSync(localRequire.resolve('swagger-ui-dist/' + file));
    app.get('/docs/' + file, async (_, reply) =>
      reply.type(file.endsWith('.css') ? 'text/css' : 'application/javascript').send(asset));
  }
  app.get('/docs', async (_, reply) => reply.type('text/html').send(`<!doctype html>
    <meta charset="utf-8"><title>Events API</title><link rel="stylesheet" href="/docs/swagger-ui.css">
    <div id="api"></div><script src="/docs/swagger-ui-bundle.js"></script>
    <script>SwaggerUIBundle({url:'/docs/openapi.json',dom_id:'#api',validatorUrl:null,defaultModelsExpandDepth:-1})</script>`));
}
