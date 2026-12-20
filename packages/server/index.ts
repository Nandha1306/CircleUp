import Fastify, { type FastifyInstance } from 'fastify';
import { readFileSync } from 'node:fs';
import { createServer as httpServer } from 'node:http';
import { createServer as httpsServer } from 'node:https';

export function createService(name: string, register: (app: FastifyInstance) => void) {
  const local = process.env.CIRCLEUP_LOCAL === '1';
  if (local && process.env.NODE_ENV === 'production') {
    throw new Error('Local mode is only available during development');
  }
  const app = Fastify({
    serverFactory(handler) {
      if (local) return httpServer(handler);
      return httpsServer({
        key: readFileSync('/run/tls/key.pem'),
        cert: readFileSync('/run/tls/cert.pem'),
        ca: readFileSync('/run/tls/ca.pem'),
        requestCert: true,
        rejectUnauthorized: true,
      }, handler);
    },
    // Upload grants are credentials too; keep them out of structured HTTP logs.
    logger: process.env.NODE_ENV === 'test' ? false : { redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["upload-token"]'] },
  });
  app.get('/healthz', () => ({ service: name, status: 'ok' }));
  app.get('/readyz', () => ({ service: name, status: 'ready' }));
  register(app);
  return app;
}

export async function start(name: string, port: number, register: (app: FastifyInstance) => void) {
  const app = createService(name, register);
  const host = process.env.CIRCLEUP_LOCAL === '1' ? '127.0.0.1' : '0.0.0.0';
  await app.listen({ port, host });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => void app.close());
  }
}
