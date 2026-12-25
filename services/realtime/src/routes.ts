import type { FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import { RealtimeError, ticketCredential, type ActorVerifier } from './auth.js';
import type { TicketService } from './tickets.js';
import type { MembershipProvider } from './membership.js';
import { SocketConnection } from './socket.js';
import { Admission } from './admission.js';
import type { ReplayStore } from './replay.js';

/** Everything the Realtime routes need. */
export interface RealtimeDependencies {
  verifier: ActorVerifier;
  tickets: TicketService;
  membership: MembershipProvider;
  webOrigin: string;
  ready(): Promise<void>;
  close(): Promise<void>;
  handshakeMs?: number;
  replay?: ReplayStore;
  pollMs?: number;
}

/** Configure providers explicitly; unconfigured shared probes expose no credential endpoints. */
export function register(
  app: FastifyInstance,
  dependencies?: RealtimeDependencies
): void {
  if (!dependencies) return;
  const connections = new Set<SocketConnection>();
  const admission = new Admission();

  app.setErrorHandler((error, request, reply) => {
    const invalid =
      error instanceof Error &&
      ('validation' in error ||
        'statusCode' in error && [400, 413, 415].includes(Number(error.statusCode)));

    const status = error instanceof RealtimeError ? error.status : invalid ? 400 : 503;

    const code =
      error instanceof RealtimeError
        ? error.code
        : status === 400
          ? 'INVALID_REQUEST'
          : 'DEPENDENCY_UNAVAILABLE';

    reply
      .code(status)
      .type('application/problem+json')
      .send({
        type: `urn:circleup:error:${status}`,
        title: code,
        status,
        code,
        requestId: request.id,
      });
  });

  app.addHook('onRequest', async (request, reply) => {
    if (request.url.startsWith('/v1/realtime/')) admission.take(`ip:${request.ip}`, 120);

    if (request.headers.origin === dependencies.webOrigin) {
      reply
        .header('Access-Control-Allow-Origin', dependencies.webOrigin)
        .header('Vary', 'Origin');
    }
  });

  // CORS preflight: the browser asks permission before the real POST.
  app.options('/v1/realtime/tickets', async (request, reply) => {
    if (request.headers.origin !== dependencies.webOrigin) {
      throw new RealtimeError(403, 'INVALID_CLIENT_CONTEXT');
    }

    return reply
      .header('Access-Control-Allow-Methods', 'POST')
      .header(
        'Access-Control-Allow-Headers',
        'Authorization, X-CircleUp-Client, Content-Type'
      )
      .code(204)
      .send();
  });

  // Exchange a login token for a short-lived, single-use socket ticket.
  app.post('/v1/realtime/tickets', { bodyLimit: 256 }, async (request, reply) => {
    if (request.body !== undefined || Object.keys(request.query as object).length) {
      throw new RealtimeError(400, 'INVALID_REQUEST');
    }

    const actor = await dependencies.verifier.verify(
      ticketCredential(request, dependencies.webOrigin)
    );

    admission.take(`actor:${actor.userId}`, 10);
    const result = await dependencies.tickets.issue(actor);

    return reply
      .code(201)
      .header('Cache-Control', 'no-store')
      .header('Pragma', 'no-cache')
      .send(result);
  });

  // Register the plugin before its routes; message listeners attach before asynchronous work.
  app.register(async scope => {
    await scope.register(websocket, {
      options: { maxPayload: 4096, perMessageDeflate: false }
    });

    scope.get(
      '/v1/realtime/socket',
      {
        websocket: true,
        preValidation: async request => {
          if (
            Object.keys(request.query as object).length ||
            request.headers.origin && request.headers.origin !== dependencies.webOrigin)
           {
            throw new RealtimeError(403, 'INVALID_CLIENT_CONTEXT');
          }

          if (connections.size >= 256) throw new RealtimeError(429, 'CONNECTION_LIMIT');
        },
      },
      socket => {
        const connection = new SocketConnection(
          socket,
          dependencies.tickets,
          dependencies.membership,
          () => connections.delete(connection),
          dependencies.handshakeMs,
          dependencies.replay,
          dependencies.pollMs
        );

        connections.add(connection);
      }
    );
  });

  app.addHook('preClose', async () => {
    for (const connection of connections) connection.close();
  });

  app.addHook('onClose', async () => dependencies.close());
}
