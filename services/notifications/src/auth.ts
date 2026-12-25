import { readFileSync } from 'node:fs';
import { importSPKI, jwtVerify } from 'jose';
import type { FastifyRequest } from 'fastify';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

/** Returns the signed-in user id, or nothing when the request is not authenticated. */
export type Principal = (request: FastifyRequest) => Promise<string | undefined>;

// Only deployment configuration can select the key and trust boundaries.
/** Build the authenticator: verify JWTs when configured, else allow the local user. */
export function principal(local: () => string | undefined): Principal {
  const {
    NOTIFICATIONS_PUBLIC_KEY_FILE: file,
    NOTIFICATIONS_TOKEN_ISSUER: issuer,
    NOTIFICATIONS_TOKEN_AUDIENCE: audience,
    NOTIFICATIONS_TOKEN_KEY_ID: kid
  } = process.env;

  if (![file, issuer, audience, kid].some(Boolean)) {
    return async request =>
      request.headers.authorization === undefined ? local() : undefined;
  }

  if (!file || !issuer || !audience || !kid) {
    throw Error('Incomplete Notifications verification policy');
  }

  const pem = readFileSync(file, 'utf8');
  let key: ReturnType<typeof importSPKI> | undefined;

  return async request => {
    const token = /^Bearer ([^\s]+)$/i.exec(request.headers.authorization ?? '')?.[1];
    if (!token || token.length > 8192) return;

    try {
      key ??= importSPKI(pem, 'ES256');

      const { payload: p, protectedHeader } = await jwtVerify(token, await key, {
        algorithms: ['ES256'],
        typ: 'at+jwt',
        issuer,
        audience,
        requiredClaims: ['sub', 'sid', 'email', 'email_verified', 'iat', 'exp', 'jti'],
      });

      if (
        protectedHeader.kid !== kid ||
        !uuid.test(p.sub ?? '') ||
        typeof p.sid !== 'string' ||
        !uuid.test(p.sid) ||
        typeof p.email !== 'string' ||
        !p.email ||
        p.email_verified !== true ||
        typeof p.jti !== 'string' ||
        !p.jti ||
        typeof p.iat !== 'number' ||
        typeof p.exp !== 'number' ||
        p.iat > Date.now() / 1000 ||
        p.exp <= p.iat
      ) {
        return;
      }

      return p.sub;
    } catch {
      // Never return token details or retry with the local principal.
      return undefined;
    }
  };
}
