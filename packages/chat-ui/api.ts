import type { MemberSessionAccess } from '../member-ui/session';

/** One message as the Groups service returns it. */
export interface ChatMessage {
  id: string;
  senderId: string;
  body: string;
  createdAt: string;
  photoId?: string;
}

/** One page of a circle's chat, newest first. */
export interface ChatPage {
  items: ChatMessage[];
  nextCursor?: string;
  /** Who is typing and how far others have read; newest page only, and missing from older servers. */
  typing?: string[];
  readBy?: ChatRead[];
}

/** The newest message on a page that one person has read. */
export interface ChatRead {
  userId: string;
  messageId: string;
}

/** Create the chat API client for one circle. */
export function createChatApi({ origin, groupId, session, fetch: send }: {
  origin: string;
  groupId: string;
  session: MemberSessionAccess;
  fetch?: typeof fetch;
}) {
  const base = `${origin}/v1/groups/${encodeURIComponent(groupId)}/messages`;

  /** Send one signed-in request, giving up after 10 seconds or when the screen cancels it. */
  async function request<T>(
    signal: AbortSignal,
    { path = '', method = 'GET', body, key }: { path?: string; method?: string; body?: object; key?: string } = {},
  ): Promise<T> {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const timer = setTimeout(cancel, 10_000);

    signal.addEventListener('abort', cancel, { once: true });
    // An already cancelled signal never fires its event.
    if (signal.aborted) cancel();

    try {
      const token = await session.access(controller.signal);
      if (controller.signal.aborted) throw new Error('Request cancelled');

      const response = await (send ?? fetch)(base + path, {
        method,
        signal: controller.signal,
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(key ? { 'Idempotency-Key': key } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });

      if (!response.ok) {
        let code: string | undefined;
        try {
          const problem = await response.json() as { code?: unknown };
          if (typeof problem.code === 'string') code = problem.code;
        } catch {
          // Older gateways may return an empty or non-JSON error body.
        }
        throw Object.assign(new Error('Chat request failed'), { status: response.status, code });
      }

      return (response.status === 204 ? undefined : await response.json()) as T;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  }

  return {
    /** Read the newest page, or the one before `cursor`. */
    list: (signal: AbortSignal, cursor?: string) =>
      request<ChatPage>(signal, { path: cursor ? '?cursor=' + encodeURIComponent(cursor) : '' }),

    /** Send a message; the same key makes a retry safe. */
    send: (body: string, key: string, signal: AbortSignal, photoId?: string) =>
      // Without a photo the field is left out of the JSON, as an older server expects.
      request<ChatMessage>(signal, { method: 'POST', body: { body, photoId }, key }),

    /** Delete a message for everyone. */
    remove: (id: string, signal: AbortSignal) =>
      request<void>(signal, { path: '/' + encodeURIComponent(id), method: 'DELETE' }),

    /** Remember that the chat was read up to this message. */
    markRead: (messageId: string, signal: AbortSignal) =>
      request<void>(signal, { path: '/read', method: 'PUT', body: { messageId } }),

    /** Say that this member is typing. */
    typing: (signal: AbortSignal) => request<void>(signal, { path: '/typing', method: 'POST' }),
  };
}
