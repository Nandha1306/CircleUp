import { readFileSync } from 'node:fs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { PublicActorVerifier, type Actor } from './server.js';

const principals = new WeakMap<FastifyRequest, Actor>();

/** A configured public key selects real member mode; fixture credentials never enter this path. */
export function memberMode(): boolean {
  return Boolean(process.env.MEMBER_JWT_PUBLIC_KEY_FILE);
}

/** Expose only an identity already verified by this request's authentication hook. */
export function memberFor(request: FastifyRequest): Actor | undefined {
  return principals.get(request);
}

/** Fail startup on invalid trust configuration and authenticate feature requests before their handlers. */
export function installMembers(app: FastifyInstance): void {
  const ready = (async () => {
    const { importSPKI } = await import('jose');
    return new PublicActorVerifier({
      publicKey: await importSPKI(readFileSync(process.env.MEMBER_JWT_PUBLIC_KEY_FILE!, 'utf8'), 'ES256'),
      issuer: process.env.MEMBER_JWT_ISSUER ?? '',
      audience: process.env.MEMBER_JWT_AUDIENCE ?? '',
      keyId: process.env.MEMBER_JWT_KEY_ID ?? '',
    });
  })();
  // Observe configuration errors immediately as well as through Fastify startup.
  void ready.catch(() => {});
  app.addHook('onReady', async () => { await ready; });
  app.addHook('preHandler', async (request, reply) => {
    if (!request.url.startsWith('/v1/') || request.method === 'OPTIONS') return;
    const token = /^Bearer ([^\s]+)$/.exec(request.headers.authorization ?? '')?.[1];
    try {
      if (!token || token.length > 8192) throw new Error('Missing member token');
      principals.set(request, await (await ready).verify(token));
    } catch {
      return reply.code(401).type('application/problem+json').send({
        type: 'urn:circleup:error:401', status: 401, code: 'INVALID_SESSION',
        title: 'Member authentication required', requestId: request.id,
      });
    }
  });
}
