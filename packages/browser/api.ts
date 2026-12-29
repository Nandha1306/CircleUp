import type { MemberSession } from '../member-ui/session';

// Credentials live in this tab's memory only. Object identity distinguishes late
// responses to pre-rotation requests from errors on the current session.
let session: { token: string; until: number } | undefined;
let expiry: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

// Connected member pages share the login owner, including serialized refresh.
let memberSession: MemberSession | undefined;

/** Let these API calls use the member's login; returns a function that undoes it. */
export function bindMemberSession(value: MemberSession) {
  memberSession = value;

  return () => {
    if (memberSession === value) memberSession = undefined;
  };
}

/** A token from the member login if there is one, else from this tab's session. */
export async function memberAccessToken(): Promise<string> {
  return memberSession ? memberSession.access() : accessToken();
}

/** Run a callback when the session ends; returns the unsubscribe function. */
export function onSessionEnd(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

/** Forget the token and tell the listeners. */
export function clearSession() {
  clearTimeout(expiry);
  session = undefined;
  listeners.forEach(listener => listener());
}

/** Store a new access token and schedule its expiry. */
export function setSession(value: { accessToken?: string; tokenType?: string; expiresIn?: number }) {
  const { accessToken, tokenType, expiresIn } = value;

  if (
    typeof accessToken !== 'string' ||
    !/^\S+$/.test(accessToken) ||
    tokenType !== 'Bearer' ||
    !expiresIn ||
    !Number.isSafeInteger(expiresIn) ||
    expiresIn < 1 ||
    expiresIn > 2147483
  ) {
    clearSession();
    throw new HttpError(401);
  }

  clearTimeout(expiry);
  session = { token: accessToken, until: Date.now() + expiresIn * 1000 };
  expiry = setTimeout(clearSession, expiresIn * 1000);
}

// Sign-in routes work with the cookie alone, so no access token is sent.
const cookieRoutes = new Set([
  '/auth/otp/request',
  '/auth/otp/verify',
  '/auth/admin/mfa',
  '/auth/admin/session',
  '/auth/session/refresh',
  '/auth/session',
]);

// Media uses this tab's existing session; it must not create a second login.
export function accessToken(): string {
  if (!session || session.until <= Date.now()) {
    clearSession();
    throw new HttpError(401);
  }

  return session.token;
}

// Identity sets HttpOnly cookies. Never persist OTPs or tokens in browser storage.
/** One request to /v1 with the current token; errors become HttpError. */
export async function api<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  key?: string,
  conditional?: { etag?: string; cached?: T; received?: (etag: string, value: T) => void },
): Promise<T> {
  const member = memberSession;
  const current = session;
  const protectedRoute = !cookieRoutes.has(path);

  if (protectedRoute && !member && (!current || current.until <= Date.now())) {
    clearSession();
    throw new HttpError(401);
  }

  const token = protectedRoute ? member ? await member.access() : current?.token : undefined;

  if (member && (member !== memberSession || !member.identity)) throw new HttpError(401);

  const response = await fetch('/v1' + path, {
    method,
    redirect: 'error',
    credentials: 'same-origin',
    signal: AbortSignal.timeout(15000),
    headers: {
      ...(token && { Authorization: 'Bearer ' + token }),
      'X-CircleUp-Client': 'web',
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(key && { 'Idempotency-Key': key }),
      ...(conditional?.etag && method === 'GET' && { 'If-None-Match': conditional.etag }),
      ...((method === 'PUT' || method === 'POST' && path.endsWith('/rollback')) &&
        typeof body === 'object' &&
        body !== null &&
        'expectedVersion' in body &&
        typeof body.expectedVersion === 'string' && { 'If-Match': '"' + body.expectedVersion + '"' }),
    },
    body: JSON.stringify(body),
  });

  if (response.status === 401) {
    if (member && member === memberSession) member.dispose();
    else if (!member && current && current === session) clearSession();
  }

  if (member && (member !== memberSession || !member.identity)) throw new HttpError(401);
  if (response.status === 304 && conditional?.cached !== undefined) return conditional.cached;
  if (!response.ok) {
    let code: string | undefined;
    if (response.status === 403) {
      const problem: unknown = await response.json().catch(() => undefined);
      if (
        problem && typeof problem === 'object' &&
        (problem as { code?: unknown }).code === 'PARENT_NOTIFICATION_LOCKED'
      ) {
        code = 'PARENT_NOTIFICATION_LOCKED';
      }
    }
    throw new HttpError(response.status, code);
  }
  // Only callers expecting no content use the 204 endpoints.
  if (response.status === 204) return undefined as T;
  // An image arrives as a Blob, which the page shows through a temporary address.
  if (response.headers.get('content-type')?.startsWith('image/')) return (await response.blob()) as T;
  const payload = await response.json();
  const etag = response.headers.get('etag');

  if (etag) conditional?.received?.(etag, payload);
  // Never restore a session from a refresh that finished after expiry or logout.
  if (path === '/auth/session/refresh' && current !== session) throw new HttpError(401);

  return payload;
}

/** A refused request, with a message that is safe to show. */
export class HttpError extends Error {
  /** Pick a readable message for the status code. */
  constructor(readonly status: number, readonly code?: string) {
    super(
      (
        {
          400: 'Check your entries and try again.',
          401: 'Check your code or sign in again.',
          403: 'Access denied for this account or scope.',
          409: 'Version or request conflict. Reload and review before saving.',
          412: 'This version is stale. Reload and review before saving.',
          429: 'Too many attempts. Wait before trying again.',
        } as Record<number, string>
      )[status] ?? 'Request failed (' + status + ').',
    );
  }
}

/** The message to show for any error. */
export function feedback(error: unknown) {
  return error instanceof HttpError ? error.message : 'Cannot reach the service. Check your connection.';
}

// A member session alone must never unlock the admin workspace.
/** The admin's authenticator challenge id, or a 403 if there is none. */
export function challengeId(result: { method?: string; challengeId?: string; expiresAt?: string }) {
  if (result.method === 'totp' && result.challengeId && Date.parse(result.expiresAt ?? '') > Date.now()) {
    return result.challengeId;
  }

  throw new HttpError(403);
}
