import Fastify, { type FastifyInstance } from 'fastify';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer as httpServer } from 'node:http';
import { createServer as httpsServer } from 'node:https';

/** Build a Fastify app with health checks and the right HTTP or mTLS listener. */
export function createService(
  name: string,
  register: (app: FastifyInstance) => void,
  readinessCheck?: () => Promise<void>,
) {
  const local = process.env.CIRCLEUP_LOCAL === '1';

  if (local && process.env.NODE_ENV === 'production') {
    throw new Error('Local mode is only available during development');
  }

  const app = Fastify({
    // Outside local mode every caller must present a certificate signed by our CA (mTLS).
    serverFactory(handler) {
      if (local) {
        const directory = process.env.CIRCLEUP_LOCAL_TLS_DIR;

        return directory
          ? httpsServer(
              {
                key: readFileSync(join(directory, 'key.pem')),
                cert: readFileSync(join(directory, 'cert.pem')),
                ...(process.env.CIRCLEUP_LOCAL_MTLS === '1'
                  ? {
                      ca: readFileSync(join(directory, 'ca.pem')),
                      requestCert: true,
                      rejectUnauthorized: true,
                    }
                  : {}),
              },
              handler,
            )
          : httpServer(handler);
      }

      return httpsServer(
        {
          key: readFileSync('/run/tls/key.pem'),
          cert: readFileSync('/run/tls/cert.pem'),
          ca: readFileSync('/run/tls/ca.pem'),
          requestCert: true,
          rejectUnauthorized: true,
        },
        handler,
      );
    },
    logger:
      process.env.NODE_ENV === 'test'
        ? false
        : {
            // Keep tokens and cookies out of the logs.
            redact: [
              'req.headers.authorization',
              'req.headers.cookie',
              'req.headers["upload-token"]',
            ],
          },
  });

  // healthz: the process is up. readyz: its dependencies work too.
  app.get('/healthz', () => ({
    service: name,
    status: 'ok',
  }));

  app.get('/readyz', async (request, reply) => {
    try {
      if (readinessCheck) {
        await readinessCheck();
      }

      return reply.code(200).send({
        service: name,
        status: 'ready',
      });
    } catch {
      request.log.warn('Service readiness check failed');

      return reply.code(503).send({
        service: name,
        status: 'not_ready',
      });
    }
  });

  register(app);

  return app;
}

/** Listen on the port and close cleanly on Ctrl+C or container stop. */
export async function start(
  name: string,
  port: number,
  register: (app: FastifyInstance) => void,
  readinessCheck?: () => Promise<void>,
) {
  const app = createService(name, register, readinessCheck);

  const host = process.env.CIRCLEUP_LOCAL === '1' ? '127.0.0.1' : '0.0.0.0';

  await app.listen({ port, host });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => void app.close());
  }
}
