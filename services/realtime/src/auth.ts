import type { FastifyRequest } from 'fastify';
import { MemberError as RealtimeError } from '../../../packages/member-auth/server.js';

export {
  MemberError as RealtimeError,
  PublicActorVerifier,
  uuid
} from '../../../packages/member-auth/server.js';

export type { Actor, ActorVerifier } from '../../../packages/member-auth/server.js';

/** Browser requests use in-memory bearer tokens because Identity cookies are scoped to /v1. */
export function ticketCredential(request: FastifyRequest, webOrigin: string): string {
  const client = request.headers['x-circleup-client'];
  const origin = request.headers.origin;

  const permitted =
    client === 'web' && origin === webOrigin || client === 'mobile' && !origin;

  if (!permitted || request.headers.cookie) {
    throw new RealtimeError(403, 'INVALID_CLIENT_CONTEXT');
  }

  const token = /^Bearer ([^\s]+)$/.exec(request.headers.authorization ?? '')?.[1];

  if (!token || token.length > 8192) throw new RealtimeError(401, 'INVALID_SESSION');

  return token;
}
