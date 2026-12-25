import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';

// Load only on the development host. Production images omit the shared docs.
/** Serve the API documentation page at /docs. */
export function registerDocs(app: FastifyInstance) {
  const root = process.cwd().endsWith('notifications') ? resolve('../..') : process.cwd();
  const contract = resolve(root, 'docs v2/openapi.json');

  if (!existsSync(contract)) return;
  const spec = JSON.parse(readFileSync(contract, 'utf8'));

  // The shared placeholder is not a valid keyset cursor. Start on page one.
  delete spec.components.parameters.Cursor.example;
  spec.servers = [{ url: '/v1' }];

  spec.info = {
    ...spec.info,
    title: 'CircleUp Notifications',
    description: 'Development only. Uses a fixed local account.'
  };

  spec.paths = Object.fromEntries(
    Object.entries(spec.paths).filter(([path]) => path.startsWith('/notifications'))
  );

  const localRequire = createRequire(
    resolve(root, 'services/notifications/package.json')
  );

  app.get('/docs/openapi.json', async () => spec);

  for (const file of ['swagger-ui.css', 'swagger-ui-bundle.js']) {
    const asset = readFileSync(localRequire.resolve('swagger-ui-dist/' + file));

    app.get('/docs/' + file, async (_, reply) =>
      reply
        .type(file.endsWith('.css') ? 'text/css' : 'application/javascript')
        .send(asset)
    );
  }

  app.get('/docs', async (_, reply) =>
    reply.type('text/html').send(`<!doctype html>
    <meta charset="utf-8"><title>Notifications API</title><link rel="stylesheet" href="/docs/swagger-ui.css">
    <div id="api"></div><script src="/docs/swagger-ui-bundle.js"></script>
    <script>SwaggerUIBundle({url:'/docs/openapi.json',dom_id:'#api',deepLinking:true,validatorUrl:null,defaultModelsExpandDepth:-1})</script>`)
  );
}
