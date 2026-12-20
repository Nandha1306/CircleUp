import { jwtVerify, type CryptoKey } from 'jose';
import type { FastifyRequest } from 'fastify';

export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Actor {
  userId: string;
  sessionId: string;
  expiresAt: number;
}

/** Carry a public category without exposing provider errors or credentials. */
export class RealtimeError extends Error {
  /** Public status/code stay separate from the private provider error that triggered them. */
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
}

export interface ActorVerifier {
  verify(token: string): Promise<Actor>;
}

/** Verify Identity's established access-token contract using only its public key. */
export class PublicActorVerifier implements ActorVerifier {
  /** Accept trusted verification policy at startup, never from the submitted token. */
  constructor(private readonly config: {
    publicKey: CryptoKey;
    issuer: string;
    audience: string;
    keyId: string;
  }) {
    if (!config.issuer || !config.audience || !config.keyId) {
      throw new Error('Invalid token configuration');
    }
  }

  /** Library verification precedes all application use of the submitted identity. */
  async verify(token: string): Promise<Actor> {
    try {
      const { payload, protectedHeader } = await jwtVerify(token, this.config.publicKey, {
        algorithms: ['ES256'],
        typ: 'at+jwt',
        issuer: this.config.issuer,
        audience: this.config.audience,
        requiredClaims: ['sub', 'sid', 'email', 'email_verified', 'iat', 'exp', 'jti'],
        clockTolerance: 0,
      });
      if (protectedHeader.kid !== this.config.keyId ||
          typeof payload.sub !== 'string' || !uuid.test(payload.sub) ||
          typeof payload.sid !== 'string' || !uuid.test(payload.sid) ||
          typeof payload.email !== 'string' || !payload.email || payload.email_verified !== true ||
          typeof payload.jti !== 'string' || !payload.jti ||
          typeof payload.exp !== 'number' || typeof payload.iat !== 'number' ||
          payload.iat > Date.now() / 1000 || payload.exp <= payload.iat) {
        throw new Error('Invalid claims');
      }
      return { userId: payload.sub, sessionId: payload.sid, expiresAt: payload.exp * 1000 };
    } catch {
      throw new RealtimeError(401, 'INVALID_SESSION');
    }
  }
}

/** Browser requests use in-memory bearer tokens because Identity cookies are scoped to /v1. */
export function ticketCredential(request: FastifyRequest, webOrigin: string): string {
  const client = request.headers['x-circleup-client'];
  const origin = request.headers.origin;
  const permitted = client === 'web' && origin === webOrigin || client === 'mobile' && !origin;
  if (!permitted || request.headers.cookie) throw new RealtimeError(403, 'INVALID_CLIENT_CONTEXT');
  const token = /^Bearer ([^\s]+)$/.exec(request.headers.authorization ?? '')?.[1];
  if (!token || token.length > 8192) throw new RealtimeError(401, 'INVALID_SESSION');
  return token;
}
