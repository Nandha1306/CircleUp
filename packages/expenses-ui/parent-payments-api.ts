import type { MemberSessionAccess } from '../member-ui/session';

export type LinkedParent = { id: string; displayName: string };
export type ParentPayment = {
  id: string; groupId: string; childId: string; parentId: string; toUserId: string;
  amountMinor: string; currency: string; status: 'pending'|'approved'|'declined';
  settlementId?: string; createdAt: string; decidedAt?: string;
};
export class ParentPaymentError extends Error {
  constructor(readonly status: number) {
    super(status === 409 ? 'This request changed. Refresh and try again.' : status === 403
      ? 'Your active parent link is no longer available.' : status === 404
        ? 'This request is no longer available.' : 'Parent payment requests are unavailable. Try again shortly.');
  }
}

/** Small API client shared by the student expense form and parent Family screen. */
export function createParentPaymentApi({
  origin,
  session,
  fetch: send = fetch,
}: {
  origin: string;
  session: MemberSessionAccess;
  fetch?: typeof fetch;
}) {
  const base = origin.replace(/\/$/, '');
  const identity = session.identity;

  async function request<T>(path: string, body?: object, key?: string, signal?: AbortSignal): Promise<T> {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    const timer = setTimeout(cancel, 10000);

    try {
      const token = await session.access(controller.signal);
      if (controller.signal.aborted) throw new ParentPaymentError(503);
      if (!identity || session.identity?.sessionId !== identity.sessionId || session.identity?.userId !== identity.userId) {
        throw new ParentPaymentError(401);
      }
      const response = await send(base + '/v1' + path, {
        method: key ? 'POST' : 'GET', credentials: 'omit', cache: 'no-store', signal: controller.signal,
        headers: {
          Authorization: 'Bearer ' + token,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(key ? { 'Idempotency-Key': key } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) throw new ParentPaymentError(response.status);
      const result = await response.json() as T;
      if (controller.signal.aborted) throw new ParentPaymentError(503);
      if (session.identity?.sessionId !== identity.sessionId || session.identity?.userId !== identity.userId) {
        throw new ParentPaymentError(401);
      }
      return result;
    } catch (error) {
      if (error instanceof ParentPaymentError) throw error;
      throw new ParentPaymentError(503);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  }
  return {
    context: (groupId: string, signal?: AbortSignal) => request<{ parents: LinkedParent[]; currency: string }>(`/groups/${encodeURIComponent(groupId)}/parent-payment-context`, undefined, undefined, signal),
    create: (groupId: string, input: { parentId: string; toUserId: string; amountMinor: string }, key: string, signal?: AbortSignal) => request<ParentPayment>(`/groups/${encodeURIComponent(groupId)}/parent-payment-requests`, input, key, signal),
    own: (groupId: string, signal?: AbortSignal, cursor?: string) => request<{ items: ParentPayment[]; nextCursor?: string }>(`/groups/${encodeURIComponent(groupId)}/parent-payment-requests${cursor ? '?cursor=' + encodeURIComponent(cursor) : ''}`, undefined, undefined, signal),
    inbox: (signal?: AbortSignal, cursor?: string) => request<{ items: ParentPayment[]; nextCursor?: string }>('/parent-payment-requests' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''), undefined, undefined, signal),
    decide: (id: string, decision: 'approve' | 'decline', key: string, signal?: AbortSignal) => request<ParentPayment>(`/parent-payment-requests/${encodeURIComponent(id)}/decision`, { decision }, key, signal),
  };
}

/** Use Web Crypto for a retry key that stays local to one form submission. */
export function parentPaymentKey() {
  return globalThis.crypto?.randomUUID?.() ??
    `parent-payment-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}
