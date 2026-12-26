import type { MemberSessionAccess } from '../member-ui/session';
import { CallError, type Call, type CallApi, type Grant } from './model';

/** What the call API client needs. */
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

/** Create a signal that cancels a slow request, and a function that clears its timer. */
function requestTimeout(milliseconds: number) {
  // React Native may not have AbortSignal.timeout, so the timer is made by hand.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), milliseconds);

  return {
    signal: controller.signal,
    clear: () => clearTimeout(timer),
  };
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
    const timeout = requestTimeout(10_000);
    const signal = extra.signal ?? timeout.signal;

    try {
      let response: Response;

      try {
        response = await (send ?? fetch)(base + path, {
          method,
          signal,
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

      if (response.status === 204) return undefined as T;

      try {
        return (await response.json()) as T;
      } catch (error) {
        // The answer can also stall after the headers, while the body is being read.
        if (signal.aborted) throw new CallError(503, 'DEPENDENCY_UNAVAILABLE');
        throw error;
      }
    } finally {
      timeout.clear();
    }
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

    /** Start a new group or one-to-one call in this group. */
    start: (mode, calleeId) =>
      request<Call>('', 'POST', { body: calleeId ? { mode, calleeId } : { mode }, key: retryKey() }),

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
