import type { FastifyReply, FastifyRequest } from 'fastify';
import { IdentityError } from '../registration/errors.js';
import type { SessionResponse } from '../registration/types.js';

// A literal union permits these two names only during TypeScript checking.
export type SessionClient = 'web' | 'mobile';

const accessCookie = 'circleup_access';
const refreshCookie = 'circleup_refresh';

// Shared cookie protections.
const cookieOptions = {
  // HTTPS-only delivery; HttpOnly prevents JavaScript from reading the cookie itself.
  secure: true,
  httpOnly: true,
  // Keep the literal type for the cookie plugin; Origin/custom-header checks also protect requests.
  sameSite: 'strict' as const,
};

const accessPath = '/v1';
const refreshPath = '/v1/auth/session';

/** Require an explicit transport; browser cookies additionally require an exact trusted Origin. */
export function sessionClient(
  request: FastifyRequest,
  webOrigin: string,
  adminWebOrigin?: string,
): SessionClient {
  const client = request.headers['x-circleup-client'];
  const origin = request.headers.origin;
  const hasCookies = request.cookies[accessCookie] || request.cookies[refreshCookie];

  const trustedBrowser =
    origin === webOrigin || Boolean(adminWebOrigin && origin === adminWebOrigin);

  if (client === 'web' && trustedBrowser) return 'web';
  // Browser cookies cannot be relabeled as mobile to bypass the trusted-Origin requirement.
  if (client === 'mobile' && !origin && !hasCookies) return 'mobile';

  throw new IdentityError(403, 'INVALID_CLIENT_CONTEXT', 'Client context is not permitted');
}

/** Set secure browser cookies or return mobile credentials without exposing browser refresh secrets. */
export function sendSession(
  reply: FastifyReply,
  result: SessionResponse,
  client: SessionClient,
): SessionResponse {
  // Credentials should not be retained in HTTP caches.
  reply.header('Cache-Control', 'no-store');
  reply.header('Pragma', 'no-cache');

  // Select public fields explicitly so internal expiry metadata cannot leak into JSON.
  const publicResult = {
    accessToken: result.accessToken,
    expiresIn: result.expiresIn,
    tokenType: result.tokenType,
    ...(result.accountState ? { accountState: result.accountState } : {}),
  };

  if (client === 'mobile') {
    return { ...publicResult, refreshToken: result.refreshToken };
  }

  if (!result.refreshToken) throw new Error('Refresh credential missing');

  reply.setCookie(accessCookie, result.accessToken, {
    ...cookieOptions,
    path: accessPath,
    maxAge: result.expiresIn,
  });

  // Rotation uses the remaining absolute lifetime instead of renewing a 30-day cookie indefinitely.
  reply.setCookie(refreshCookie, result.refreshToken, {
    ...cookieOptions,
    path: refreshPath,
    maxAge: result.refreshExpiresIn ?? 30 * 24 * 60 * 60,
  });

  // Current browser JSON still contains accessToken, but deliberately excludes refreshToken.
  return publicResult;
}

/** Reject ambiguous cookie/body credentials rather than guessing which account to rotate. */
export function refreshCredential(
  request: FastifyRequest,
  client: SessionClient,
  body: { refreshToken?: string } | undefined,
): string {
  if (client === 'web' && body?.refreshToken !== undefined) {
    throw new IdentityError(400, 'INVALID_REQUEST', 'Web refresh uses its cookie');
  }

  // The ternary chooses the transport; ?. safely reads an optional JSON body.
  const token = client === 'web' ? request.cookies[refreshCookie] : body?.refreshToken;

  if (!token) throw new IdentityError(401, 'INVALID_SESSION', 'Session is invalid or unavailable');

  return token;
}

/** Use the agreed access credential for logout, requiring the same browser request protection. */
export function accessCredential(request: FastifyRequest, client: SessionClient): string {
  const authorization = request.headers.authorization;

  if (client === 'web' && authorization) {
    throw new IdentityError(400, 'INVALID_REQUEST', 'Web logout uses its cookie');
  }

  // The regular expression requires one Bearer credential; capture group [1] extracts its token.
  const token =
    client === 'web'
      ? request.cookies[accessCookie]
      : /^Bearer ([^\s]+)$/.exec(authorization ?? '')?.[1];

  if (!token) throw new IdentityError(401, 'INVALID_SESSION', 'Session is invalid or unavailable');

  return token;
}

/** Clear cookies with the same scope and protections used when setting them. */
export function clearSession(reply: FastifyReply): void {
  reply.clearCookie(accessCookie, { ...cookieOptions, path: accessPath });
  reply.clearCookie(refreshCookie, { ...cookieOptions, path: refreshPath });
  reply.header('Cache-Control', 'no-store');
}
