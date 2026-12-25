import Fastify from 'fastify';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { register, type RealtimeDependencies } from './routes.js';

/** Keep provider readiness local to Realtime instead of altering every shared service probe. */
export function createRealtime(dependencies: RealtimeDependencies, local = false) {
  if (local && process.env.NODE_ENV === 'production') {
    throw new Error('Local mode denied');
  }

  const tlsDirectory = process.env.REALTIME_TLS_DIR ?? '/run/tls';

  const app = Fastify({
    bodyLimit: 4096,
    logger: false,
    ...(local
      ? process.env.CIRCLEUP_LOCAL_TLS_DIR
        ? {
            https: {
              key: readFileSync(join(process.env.CIRCLEUP_LOCAL_TLS_DIR, 'key.pem')),
              cert: readFileSync(join(process.env.CIRCLEUP_LOCAL_TLS_DIR, 'cert.pem')),
              ...(process.env.CIRCLEUP_LOCAL_MTLS === '1'
                ? {
                    ca: readFileSync(join(process.env.CIRCLEUP_LOCAL_TLS_DIR, 'ca.pem')),
                    requestCert: true,
                    rejectUnauthorized: true,
                  }
                : {}),
            }
          }
        : {}
      : {
          https: {
            key: readFileSync(join(tlsDirectory, 'key.pem')),
            cert: readFileSync(join(tlsDirectory, 'cert.pem')),
            ca: readFileSync(join(tlsDirectory, 'ca.pem')),
            requestCert: true,
            rejectUnauthorized: true,
          }
        }),
  });

  app.get('/healthz', async () => ({ service: 'realtime', status: 'ok' }));

  app.get('/readyz', async (_request, reply) => {
    try {
      await dependencies.ready();
      return { service: 'realtime', status: 'ready' };
    } catch {
      return reply.code(503).send({ service: 'realtime', status: 'unavailable' });
    }
  });

  register(app, dependencies);

  return app;
}
