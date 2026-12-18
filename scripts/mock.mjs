import { readFileSync } from 'node:fs';
import Fastify from 'fastify';

const spec = JSON.parse(readFileSync('docs v2/openapi.json', 'utf8'));
const ports = new Set(Object.values(JSON.parse(readFileSync('packages/service-inventory.json', 'utf8'))));
const app = Fastify();

// Stateless responses for building screens before the feature services are ready.
for (const [path, methods] of Object.entries(spec.paths)) {
  for (const [method, operation] of Object.entries(methods)) {
    if (!ports.has(operation['x-upstream-port']) || operation.responses['101']) continue;
    const success = Object.keys(operation.responses).find(code => code.startsWith('2'));
    app.route({
      method: method.toUpperCase(),
      url: '/v1' + path.replace(/\{(\w+)\}/g, ':$1'),
      handler(request, reply) {
        const code = request.query.mockStatus ?? success;
        const result = operation.responses[code];
        if (!result || !Object.hasOwn(operation.responses, code)) {
          return reply.code(400).send({ error: 'Choose a documented status' });
        }
        const response = result.$ref
          ? spec.components.responses[result.$ref.split('/').pop()]
          : result;
        if (code === '204') return reply.code(204).send();
        const media = Object.keys(response.content).find(type => type.endsWith('json'));
        if (!media) return reply.code(501).send({ error: 'Use a local image fixture' });
        return reply.code(Number(code)).type(media).send(response.content[media].example);
      },
    });
  }
}

await app.listen({ host: '127.0.0.1', port: 17880 });
console.log('Stage A JSON fixtures available at http://127.0.0.1:17880/v1');
