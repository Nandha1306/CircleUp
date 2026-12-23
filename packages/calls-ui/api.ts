import type { MemberSessionAccess } from '../member-ui/session';
import { CallError, type Call, type CallApi, type Grant } from './model';

export interface CallApiOptions {
  origin: string;
  groupId: string;
  session: MemberSessionAccess;
  fetch?: typeof fetch;
}

/** Make a retry key that is unique for each user action. */
function retryKey(): string {
  return globalThis.crypto?.randomUUID?.() ??
    `call-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

/** Talk to the Calls service for one group as the signed-in member. */
export function createCallApi({ origin, groupId, session, fetch: send }: CallApiOptions): CallApi {
  const base = `${origin}/v1/groups/${groupId}/calls`;

  /** Send one authenticated request and turn a refusal into a CallError. */
  async function request<T>(
    path: string,
    method: string,
    extra: { body?: object; key?: string; signal?: AbortSignal; keepalive?: boolean } = {},
  ): Promise<T> {
    let response: Response;

    try {
      response = await (send ?? fetch)(base + path, {
        method,
        signal: extra.signal ?? AbortSignal.timeout(10000),
        credentials: 'omit',
        cache: 'no-store',
        keepalive: extra.keepalive,
        headers: {
          Authorization: 'Bearer ' + (await session.access()),
          ...(extra.body ? { 'Content-Type': 'application/json' } : {}),
          ...(extra.key ? { 'Idempotency-Key': extra.key } : {}),
        },
        body: extra.body ? JSON.stringify(extra.body) : undefined,
      });
    } catch (error) {
      const status = (error as { status?: number }).status;
      throw new CallError(status ?? 503, status === 401 ? 'INVALID_SESSION' : 'DEPENDENCY_UNAVAILABLE');
    }

    if (!response.ok) {
      const problem = (await response.json().catch(() => ({}))) as { code?: string };
      throw new CallError(response.status, problem.code ?? 'REQUEST_FAILED');
    }

    return (response.status === 204 ? undefined : await response.json()) as T;
  }

  return {
    /** Read the live call; "no call" is a normal answer, not an error. */
    async active(signal) {
      try {
        return await request<Call>('/active', 'GET', { signal });
      } catch (error) {
        if (error instanceof CallError && error.code === 'NO_ACTIVE_CALL') return undefined;
        throw error;
      }
    },

    /** Start a new call in this group. */
    start: mode => request<Call>('', 'POST', { body: { mode }, key: retryKey() }),

    /** Ask for a fresh room grant. */
    join: callId => request<Grant>(`/${callId}/join`, 'POST', { key: retryKey() }),

    /** Say no, so every device of this member stops ringing. */
    decline: callId => request<void>(`/${callId}/decline`, 'POST'),

    /** Leave the call; keepalive lets the request finish while the page closes. */
    leave: (callId, closing) => request<void>(`/${callId}/participation`, 'DELETE', { keepalive: closing }),

    /** End the call for everyone. */
    end: callId => request<void>(`/${callId}`, 'DELETE'),
  };
}
