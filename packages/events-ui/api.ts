import type { MemberSessionAccess } from '../member-ui/session';

export type Choice = 'yes' | 'no' | 'maybe';
export interface EventItem {
  id: string;
  organizerId: string;
  details: { title: string; startsAt: string; timeZone: string; place: string; reminderMinutes?: number[] };
  rsvpCounts: Record<Choice, number>;
}
export interface EventInput { title: string; place: string; startsAt: string; timeZone: string }

export function buildInput({ title, place, date, time }: { title: string; place: string; date: string; time: string }): EventInput {
  if (!title.trim() || title.length > 120 || title.includes('\0')) throw new Error('Enter an event title (up to 120 characters).');
  if (!place.trim() || place.length > 200 || place.includes('\0')) throw new Error('Enter a place (up to 200 characters).');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) throw new Error('Enter a valid local date and time.');
  const [year, month, day] = date.split('-').map(Number), [hour, minute] = time.split(':').map(Number);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day || hour > 23 || minute > 59) throw new Error('Enter a valid local date and time.');
  const starts = new Date(year, month - 1, day, hour, minute);
  if (starts.getFullYear() !== year || starts.getMonth() !== month - 1 || starts.getDate() !== day || starts.getHours() !== hour || starts.getMinutes() !== minute) throw new Error('That local time does not exist because of a daylight saving change.');
  return { title: title.trim(), place: place.trim(), startsAt: starts.toISOString(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone };
}

export function createEventApi({ origin, groupId, session, fetch: send }: {
  origin: string;
  groupId: string;
  session: MemberSessionAccess;
  fetch?: typeof fetch;
}) {
  const base = `${origin}/v1/groups/${groupId}/events`;
  async function request<T>(path: string, method = 'GET', body?: object, key?: string, signal?: AbortSignal): Promise<T> {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const timer = setTimeout(cancel, 10000);
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    try {
      const response = await (send ?? fetch)(base + path, {
        method, signal: controller.signal, credentials: 'omit', cache: 'no-store',
        headers: {
          Authorization: `Bearer ${await session.access(controller.signal)}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(key ? { 'Idempotency-Key': key } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) {
        const problem = await response.json().catch(() => ({})) as { code?: string };
        throw Object.assign(new Error(problem?.code ?? 'Event request failed.'), { status: response.status, code: problem?.code });
      }
      return (response.status === 204 ? undefined : await response.json()) as T;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  }
  return {
    list: (cursor?: string, signal?: AbortSignal) => request<{ items: EventItem[]; nextCursor?: string }>(`?limit=5${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, 'GET', undefined, undefined, signal),
    detail: (id: string, signal?: AbortSignal) => request<EventItem>(`/${id}`, 'GET', undefined, undefined, signal),
    create: (input: EventInput, key: string, signal?: AbortSignal) => request<EventItem>('', 'POST', input, key, signal),
    answer: (id: string, choice: Choice, signal?: AbortSignal) => request<EventItem>(`/${id}/rsvp`, 'PUT', { choice }, undefined, signal),
  };
}
