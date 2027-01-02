import type { MemberSessionAccess } from '../member-ui/session';
import type { CallMode } from '../calls-ui/model';
import { zonedStart } from './winner';

export type EventCall = { callId: string; expiresAt: string };
export type EventAnnouncement = { action: 'notify' };

export type Choice = 'yes' | 'no' | 'maybe';

/** One member's answer to an event. */
export type Rsvp = { userId: string; choice: Choice };

/** One event as the Events service returns it. */
export interface EventItem {
  id: string;
  organizerId: string;
  details: {
    title: string;
    startsAt: string;
    timeZone: string;
    place: string;
    reminderMinutes?: number[];
    sourcePollId?: string;
  };
  /** Rises with every change; an edit must name the version it started from. */
  version: number;
  /** Set once the event was cancelled. */
  cancelledAt?: string;
  /** The server's answer to "may this member edit or cancel it?". */
  canManage: boolean;
  rsvpCounts: Record<Choice, number>;
}

export const defaultReminderMinutes = [60] as const;

export interface EventInput {
  title: string;
  place: string;
  startsAt: string;
  timeZone: string;
  reminderMinutes?: number[];
  sourcePollId?: string;
}

/** The full set of details an edit saves, with the version it was made from. */
export type EventUpdate = Omit<EventInput, 'sourcePollId'> & {
  reminderMinutes: number[];
  version: number;
};

export type EventPeriod = 'upcoming' | 'past';

/**
 * Check the event form and turn its date and time into one exact UTC instant.
 * A new event uses the device's time zone; an edit passes the event's own `timeZone`.
 */
export function buildInput({
  title,
  place,
  date,
  time,
  reminderMinutes = [...defaultReminderMinutes],
  timeZone,
}: {
  title: string;
  place: string;
  date: string;
  time: string;
  reminderMinutes?: number[];
  timeZone?: string;
}): EventInput & { reminderMinutes: number[] } {
  // PostgreSQL text cannot store the \0 character, so it is refused here.
  if (!title.trim() || title.length > 120 || title.includes('\0')) {
    throw new Error('Enter an event title (up to 120 characters).');
  }

  if (!place.trim() || place.length > 200 || place.includes('\0')) {
    throw new Error('Enter a place (up to 200 characters).');
  }

  if (timeZone) {
    return {
      title: title.trim(),
      place: place.trim(),
      startsAt: zonedStart(date, time, timeZone),
      timeZone,
      reminderMinutes: [...reminderMinutes],
    };
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
    throw new Error('Enter a valid local date and time.');
  }

  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);

  // Date silently turns 31 February into 3 March, so compare the parts with what was typed.
  const probe = new Date(Date.UTC(year, month - 1, day));

  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59
  ) {
    throw new Error('Enter a valid local date and time.');
  }

  const starts = new Date(year, month - 1, day, hour, minute);

  // The date is real, so a difference here means the clocks skipped over this time.
  if (
    starts.getFullYear() !== year ||
    starts.getMonth() !== month - 1 ||
    starts.getDate() !== day ||
    starts.getHours() !== hour ||
    starts.getMinutes() !== minute
  ) {
    throw new Error('That local time does not exist because of a daylight saving change.');
  }

  return {
    title: title.trim(),
    place: place.trim(),
    startsAt: starts.toISOString(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    reminderMinutes: [...reminderMinutes],
  };
}

/** Create the Events API client for one group. */
export function createEventApi({ origin, groupId, session, fetch: send }: {
  origin: string;
  groupId: string;
  session: MemberSessionAccess;
  fetch?: typeof fetch;
}) {
  const base = `${origin}/v1/groups/${groupId}/events`;

  /** Send one signed-in request, giving up after 10 seconds or when the screen cancels it. */
  async function request<T>(
    path: string,
    method = 'GET',
    body?: object,
    key?: string,
    signal?: AbortSignal,
    expected?: number,
  ): Promise<T> {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const timer = setTimeout(cancel, 10000);

    signal?.addEventListener('abort', cancel, { once: true });
    // An already cancelled signal never fires its event.
    if (signal?.aborted) cancel();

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
        const problem = await response.json().catch(() => ({})) as { code?: string };

        throw Object.assign(new Error(problem?.code ?? 'Event request failed.'), {
          status: response.status,
          code: problem?.code,
        });
      }

      if (expected && response.status !== expected) throw new Error('Unexpected Events response');

      // 204 means success with no body to read.
      return (response.status === 204 ? undefined : await response.json()) as T;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  }

  return {
    /** Ask Events to notify the circle's other members; the same key makes a retry safe. */
    async notify(id: string, key: string, signal?: AbortSignal) {
      const result = await request<EventAnnouncement>(
        `/${encodeURIComponent(id)}/announce`,
        'POST',
        { action: 'notify' },
        key,
        signal,
        202,
      );

      if (result?.action !== 'notify') throw new Error('Invalid event notification response');
      return result;
    },

    /** Start a call for this event; the same key makes a retry safe. */
    async startCall(id: string, mode: CallMode, key: string, signal?: AbortSignal) {
      const call = await request<EventCall>(
        `/${encodeURIComponent(id)}/call`,
        'POST',
        { mode },
        key,
        signal,
        201,
      );

      // Types are not checked at run time, so confirm the reply before the screen uses it.
      if (
        typeof call?.callId !== 'string' ||
        !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(call.callId) ||
        typeof call.expiresAt !== 'string' ||
        !Number.isFinite(Date.parse(call.expiresAt))
      ) {
        throw new Error('Invalid event call response');
      }

      return call;
    },

    /** Read one page of events; the cursor continues after the previous page. */
    list: (cursor?: string, signal?: AbortSignal, limit = 5, period: EventPeriod = 'upcoming') =>
      request<{ items: EventItem[]; nextCursor?: string }>(
        `?limit=${limit}${period === 'past' ? '&period=past' : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        'GET',
        undefined,
        undefined,
        signal,
      ),

    /** Read one event with its answer counts. */
    detail: (id: string, signal?: AbortSignal) =>
      request<EventItem>(`/${id}`, 'GET', undefined, undefined, signal),

    /** Read who answered what. */
    rsvps: (id: string, signal?: AbortSignal) =>
      request<{ items: Rsvp[] }>(`/${encodeURIComponent(id)}/rsvps`, 'GET', undefined, undefined, signal),

    /** Create an event; the same key makes a retry safe. */
    create: (input: EventInput, key: string, signal?: AbortSignal) =>
      request<EventItem>('', 'POST', input, key, signal),

    /** Replace an event's details; the same key makes a retry safe. */
    update: (id: string, input: EventUpdate, key: string, signal?: AbortSignal) =>
      request<EventItem>(`/${encodeURIComponent(id)}`, 'PUT', input, key, signal),

    /** Call an event off; the same key makes a retry safe. */
    cancel: (id: string, key: string, signal?: AbortSignal) =>
      request<EventItem>(`/${encodeURIComponent(id)}/cancel`, 'POST', undefined, key, signal),

    /** Save or replace this member's answer. */
    answer: (id: string, choice: Choice, signal?: AbortSignal) =>
      request<EventItem>(`/${id}/rsvp`, 'PUT', { choice }, undefined, signal),
  };
}
