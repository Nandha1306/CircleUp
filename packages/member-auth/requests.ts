import { readFileSync } from 'node:fs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { PublicActorVerifier, type Actor } from './server.js';
import { MemberError } from './server.js';
import { PublicAdminVerifier, permits, type AdminActor, type PolicyScope } from './admin.js';
import { SessionStatusClient } from './session-status.js';

// Verified identities are kept per request, where request data cannot overwrite them.
const principals = new WeakMap<FastifyRequest, Actor>();
const admins = new WeakMap<FastifyRequest, AdminActor>();

/** The verified admin for this request, if any. */
export function adminFor(request: FastifyRequest): AdminActor | undefined {
  return admins.get(request);
}

/** Return the admin if they may manage this scope, else refuse. */
export function requirePolicyAdmin(
  request: FastifyRequest,
  domain: string,
  scope: PolicyScope,
): AdminActor {
  const admin = admins.get(request);
  if (!admin || !permits(admin, domain, scope)) throw new MemberError(403, 'ADMIN_SCOPE_DENIED');

  return admin;
}

/** A configured public key selects real member mode; fixture credentials never enter this path. */
export function memberMode(): boolean {
  return Boolean(process.env.MEMBER_JWT_PUBLIC_KEY_FILE);
}

/** Expose only an identity already verified by this request's authentication hook. */
export function memberFor(request: FastifyRequest): Actor | undefined {
  return principals.get(request);
}

/** Fail startup on invalid trust configuration and authenticate feature requests before their handlers. */
export function installMembers(
  app: FastifyInstance,
  phase: 'onRequest' | 'preHandler' = 'preHandler',
  /** Exact route paths that prove the caller in another way, such as a signed webhook. */
  exempt: readonly string[] = [],
): void {
  const status = SessionStatusClient.configured();

  app.addHook('onClose', async () => status.close());

  // Load the public key once at startup.
  const ready = (async () => {
    const { importSPKI } = await import('jose');

    const configuration = {
      publicKey: await importSPKI(
        readFileSync(process.env.MEMBER_JWT_PUBLIC_KEY_FILE!, 'utf8'),
        'ES256',
      ),
      issuer: process.env.MEMBER_JWT_ISSUER ?? '',
      audience: process.env.MEMBER_JWT_AUDIENCE ?? '',
      keyId: process.env.MEMBER_JWT_KEY_ID ?? '',
    };

    return {
      member: new PublicActorVerifier(configuration),
      admin: new PublicAdminVerifier(configuration),
    };
  })();

  // Observe configuration errors immediately as well as through Fastify startup.
  void ready.catch(() => {});

  app.addHook('onReady', async () => {
    await ready;
    await status.ready();
  });

  // Verify the token and check with Identity that the session was not logged out.
  app.addHook(phase, async (request, reply) => {
    if (!request.url.startsWith('/v1/') || request.method === 'OPTIONS') return;
    if (exempt.includes(request.routeOptions.url ?? '')) return;
    const token = /^Bearer ([^\s]+)$/.exec(request.headers.authorization ?? '')?.[1];

    try {
      if (!token || token.length > 8192) throw new Error('Missing member token');

      const path = request.url.split('?')[0];
      if (
        path.startsWith('/v1/admin/policies/') ||
        path === '/v1/admin/groups' ||
        path.startsWith('/v1/admin/groups/')
      ) {
        const actor = await (await ready).admin.verify(token);

        await status.check(actor.userId, actor.sessionId);
        admins.set(request, actor);
      } else {
        const actor = await (await ready).member.verify(token);

        await status.check(actor.userId, actor.sessionId);
        principals.set(request, actor);
      }
    } catch (error) {
      const code = error instanceof MemberError ? error.code : 'INVALID_SESSION';
      const responseStatus = error instanceof MemberError ? error.status : 401;

      return reply
        .code(responseStatus)
        .type('application/problem+json')
        .send({
          type: `urn:circleup:error:${responseStatus}`,
          status: responseStatus,
          code,
          title: 'Member authentication required',
          requestId: request.id,
        });
    }
  });
}
