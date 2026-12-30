import { useEffect, useMemo, useRef, useState } from 'react';
import {
  createEventApi,
  type Choice,
  type EventInput,
  type EventItem,
  type EventPeriod,
  type EventUpdate,
  type Rsvp,
} from './api';
import type { MemberSessionAccess } from '../member-ui/session';
import type { CallMode } from '../calls-ui/model';

type Options = {
  groupId: string;
  origin: string;
  session: MemberSessionAccess;
  version: number;
  makeKey: () => string;
};

/** Join two pages of events by id, so a newer copy replaces the older one. */
export function combinePages(previous: EventItem[], incoming: EventItem[]) {
  const rows = new Map(previous.map(item => [item.id, item]));
  for (const item of incoming) rows.set(item.id, item);
  return [...rows.values()];
}

// Replace the loaded prefix atomically. A new event can move every cursor.
export async function refreshPages(
  list: ReturnType<typeof createEventApi>['list'],
  size: number,
  signal: AbortSignal,
  period: EventPeriod = 'upcoming',
) {
  let items: EventItem[] = [];
  let nextCursor: string | undefined;

  for (let remaining = size; remaining > 0; remaining -= 100) {
    if (signal.aborted) break;
    const page = await list(nextCursor, signal, Math.min(remaining, 100), period);
    items = combinePages(items, page.items);
    nextCursor = page.nextCursor;
    if (!nextCursor) break;
  }

  return { items, nextCursor };
}

/** Messages for refusals that mean the same whichever button was pressed. Trying again cannot help. */
export function finalRefusal(code?: string) {
  if (code === 'VERSION_CONFLICT') {
    return 'Someone else changed this event. Cancel to see the latest details, then edit again.';
  }

  if (code === 'EVENT_CANCELLED') return 'This event has been cancelled.';

  if (code === 'EVENT_MANAGER_REQUIRED') {
    return 'Only the organizer or a circle owner can change this event.';
  }

  return undefined;
}

/** All events data and actions for one circle: list, detail, create, edit, cancel, RSVP, calls and notifications. */
export function useEvents({ groupId, session, origin, version, makeKey }: Options) {
  const api = useMemo(() => createEventApi({ groupId, session, origin }), [groupId, session, origin]);
  const [items, setItems] = useState<EventItem[]>([]);
  const [detail, setDetail] = useState<EventItem>();
  const [rsvps, setRsvps] = useState<Rsvp[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [period, setPeriod] = useState<EventPeriod>('upcoming');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [denied, setDenied] = useState(false);
  const current = useRef<AbortController | undefined>(undefined);
  const retry = useRef<(() => void) | undefined>(undefined);
  const pending = useRef(new Map<string, string>());
  const lastVersion = useRef(version);
  const background = useRef<AbortController | undefined>(undefined);
  const [starting, setStarting] = useState<CallMode | 'notify'>();
  const callAttempts = useRef(new Map<string, string>());
  const notificationAttempts = useRef(new Map<string, string>());

  /** Drop all loaded data and pending keys once the member loses access. */
  function revoke(status: number) {
    current.current?.abort();
    current.current = undefined;
    pending.current.clear();
    callAttempts.current.clear();
    notificationAttempts.current.clear();
    setStarting(undefined);
    retry.current = undefined;
    setDenied(true);
    setBusy(false);
    setItems([]);
    setDetail(undefined);
    setCursor(undefined);
    setNotice('');

    setError(
      status === 401
        ? 'Your session has expired. Sign in again.'
        : 'You no longer have access to events in this circle.',
    );
  }

  /** Cancel in-flight pages and drop the old period before requesting the new list. */
  function changePeriod(next: EventPeriod) {
    if (next === period) return;
    current.current?.abort();
    current.current = undefined;
    background.current?.abort();
    background.current = undefined;
    retry.current = undefined;
    setItems([]);
    setDetail(undefined);
    setRsvps([]);
    setCursor(undefined);
    setError('');
    setNotice('');
    setPeriod(next);
  }

  // A synchronous lock covers two taps before React renders the disabled controls.
  /** Run one user action at a time, turning failures into messages and a retry. */
  async function run<T>(
    work: (signal: AbortSignal) => Promise<T>,
    apply: (result: T) => void,
    retryAction?: () => void,
    attempt?: { kind: 'call' | 'notify'; id: string },
  ) {
    if (current.current || denied) return false;
    background.current?.abort();
    const controller = new AbortController();

    current.current = controller;
    retry.current = undefined;
    setBusy(true);
    setError('');
    setNotice('');

    try {
      const result = await work(controller.signal);
      if (controller.signal.aborted) return false;
      apply(result);
      return true;
    } catch (reason) {
      if (controller.signal.aborted) return false;
      retry.current = retryAction;
      const { status, code } = (reason ?? {}) as { status?: number; code?: string };

      // These answers are final, so the next attempt needs a new key.
      if (attempt && status && [400, 404, 409].includes(status)) {
        retry.current = undefined;

        (attempt.kind === 'call' ? callAttempts.current : notificationAttempts.current).delete(
          attempt.id,
        );
      }

      const refusal = finalRefusal(code);

      if (refusal) {
        // Checked before the 403 branch below: the member still belongs to the circle.
        retry.current = undefined;
        setError(refusal);
      } else if (code === 'FEATURE_DISABLED') {
        // Turned off by an admin: the member still belongs here and may read existing events.
        setError(attempt?.kind === 'call'
          ? 'Calls are turned off right now.'
          : 'New events, edits and announcements are turned off right now.');
      } else if (status === 401 || status === 403 || code === 'GROUP_NOT_FOUND') revoke(status ?? 403);
      else if (attempt?.kind === 'notify' && status === 429) {
        setError('Please wait before notifying this circle again.');
      } else if (attempt?.kind === 'notify' && status === 400) {
        setError('The notification request was rejected.');
      } else if (attempt?.kind === 'notify' && status === 404) {
        setError('This event is no longer available.');
      } else if (attempt?.kind === 'notify' && status === 409) {
        setError('This notification request conflicts with a recent request.');
      } else if (attempt?.kind === 'notify') {
        setError('Could not confirm the notification. Try again to check the same request.');
      } else if (attempt?.kind === 'call' && status === 400) {
        setError('The call request was rejected. Check the selected mode.');
      } else if (attempt?.kind === 'call' && status === 409) {
        setError(
          code === 'CALL_ALREADY_ACTIVE'
            ? 'A call is already in progress. Use Join in the Calls section.'
            : 'The call request changed. Choose a mode to start a new attempt.',
        );
      } else if (attempt?.kind === 'call' && status !== 404) {
        setError('Could not confirm the call. Try again to check the same request.');
      } else if (status === 400) setError('Check the title, place, date and time.');
      else if (status === 404) setError('This event is no longer available.');
      else if (status === 409) setError('The request changed. Review the event and submit again.');
      else {
        setError('Could not reach Events. Please try again.');
      }

      return false;
    } finally {
      if (controller === current.current) {
        current.current = undefined;
        setStarting(undefined);
        setBusy(false);
      }
    }
  }

  /** Load the first page, or the next page when a cursor is given. */
  function load(next?: string) {
    return run(
      signal => api.list(next, signal, 5, period),
      page => {
        setItems(old => combinePages(next ? old : [], page.items));
        setCursor(page.nextCursor);
      },
      () => {
        void load(next);
      },
    );
  }

  useEffect(() => {
    void load();

    return () => {
      current.current?.abort();
      current.current = undefined;
    };
  }, [api, period]);

  // Group updates are hints. Event writes have no dedicated live feed, so also
  // re-read the visible data periodically. User actions always take priority.
  useEffect(() => {
    if (denied || busy) return;
    const pageSize = Math.max(5, Math.ceil(items.length / 5) * 5);

    /** False while the browser tab is hidden. */
    const visible = () => typeof document === 'undefined' || !document.hidden;

    /** Quietly re-read what is on screen, without the busy indicator. */
    async function update() {
      if (!visible() || current.current || background.current) return;
      const check = new AbortController();

      background.current = check;

      try {
        if (detail?.id) {
          const event = await api.detail(detail.id, check.signal);
          if (check.signal.aborted) return;
          setDetail(selected => selected?.id === event.id ? event : selected);
          setItems(old => old.map(row => row.id === event.id ? event : row));
        } else {
          const page = await refreshPages(api.list, pageSize, check.signal, period);
          if (check.signal.aborted) return;
          setItems(page.items);
          setCursor(page.nextCursor);
        }
      } catch (reason) {
        const { status, code } = reason as { status?: number; code?: string };

        if (!check.signal.aborted && (status === 401 || status === 403 || code === 'GROUP_NOT_FOUND')) {
          revoke(status ?? 403);
        }
      } finally {
        if (background.current === check) background.current = undefined;
      }
    }

    /** Refresh when the tab is shown again and stop when it is hidden. */
    const resume = () => {
      if (visible()) void update();
      else {
        background.current?.abort();
      }
    };

    if (lastVersion.current !== version) void update();
    lastVersion.current = version;
    const timer = setInterval(update, 10_000);

    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', resume);

    return () => {
      clearInterval(timer);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', resume);
      background.current?.abort();
      background.current = undefined;
    };
  }, [api, version, denied, busy, detail?.id, items.length, period]);

  const answered = detail && JSON.stringify([detail.id, detail.rsvpCounts]);

  // Read the names again only when another event opens or its counts change.
  useEffect(() => {
    if (!detail || denied) return setRsvps([]);
    const reading = new AbortController();

    // The counts are already on screen, so a failure here only leaves the names out.
    void api.rsvps(detail.id, reading.signal).then(
      page => {
        if (!reading.signal.aborted) setRsvps(page.items);
      },
      () => {
        if (!reading.signal.aborted) setRsvps([]);
      },
    );

    return () => reading.abort();
  }, [api, answered, denied]);

  /** Create an event, reusing the same key if the same input is submitted again. */
  async function create(input: EventInput) {
    const fingerprint = JSON.stringify(input);
    const key = pending.current.get(fingerprint) ?? makeKey();

    pending.current.set(fingerprint, key);

    const saved = await run(
      signal => api.create(input, key, signal),
      event => {
        pending.current.delete(fingerprint);
        setDetail(event);
      },
    );

    if (saved) {
      // The new event can appear anywhere in chronological order. Get a fresh cursor.
      void load();
      setNotice('Event created.');
    }

    return saved;
  }

  /** Save an edited event, reusing the same key if the same edit is submitted again. */
  async function update(id: string, input: EventUpdate) {
    const fingerprint = JSON.stringify({ id, input });
    const key = pending.current.get(fingerprint) ?? makeKey();

    pending.current.set(fingerprint, key);

    const saved = await run(
      signal => api.update(id, input, key, signal),
      event => {
        pending.current.delete(fingerprint);
        setDetail(event);
      },
    );

    if (saved) {
      // A new start time can move the event within the list.
      void load();
      setNotice('Event updated.');
    }

    return saved;
  }

  /** Call the open event off, reusing the same key on a retry. */
  function cancelEvent() {
    if (!detail || current.current || denied) return;
    const { id } = detail;
    const attempt = 'cancel/' + id;
    const key = pending.current.get(attempt) ?? makeKey();

    pending.current.set(attempt, key);

    void run(
      signal => api.cancel(id, key, signal),
      event => {
        pending.current.delete(attempt);
        setDetail(event);
        setItems(old => old.map(row => row.id === event.id ? event : row));
        setNotice('Event cancelled.');
      },
      cancelEvent,
    );
  }

  /** Start an audio or video call for the open event. */
  function startCall(mode: CallMode, join: (id: string) => void) {
    if (!detail || current.current || denied) return;
    const attempt = detail.id + '/' + mode;
    const key = callAttempts.current.get(attempt) ?? makeKey();

    callAttempts.current.set(attempt, key);
    setStarting(mode);

    void run(
      signal => api.startCall(detail.id, mode, key, signal),
      call => {
        callAttempts.current.delete(attempt);

        if (Date.parse(call.expiresAt) <= Date.now()) {
          setNotice('That call has expired. Start a new call to try again.');
          return;
        }

        setNotice('Call request accepted. See the Calls section for its status.');
        join(call.callId);
      },
      () => startCall(mode, join),
      { kind: 'call', id: attempt },
    );
  }

  /** Queue an inbox notification about the open event, reusing the same key on a retry. */
  async function notifyEveryone() {
    if (!detail || current.current || denied) return false;
    const eventId = detail.id;
    const key = notificationAttempts.current.get(eventId) ?? makeKey();

    notificationAttempts.current.set(eventId, key);
    setStarting('notify');

    return run(
      signal => api.notify(eventId, key, signal),
      () => {
        notificationAttempts.current.delete(eventId);
        setNotice('Members notified. Your request is queued. Delivery is not confirmed.');
      },
      () => {
        void notifyEveryone();
      },
      { kind: 'notify', id: eventId },
    );
  }

  /** Save this member's RSVP for the open event. */
  function answer(choice: Choice) {
    if (!detail) return;

    void run(
      signal => api.answer(detail.id, choice, signal),
      event => {
        setDetail(event);
        setItems(old => old.map(row => row.id === event.id ? event : row));
        setNotice('RSVP saved: ' + choice + '.');
      },
      () => answer(choice),
    );
  }

  /** Return from an event to the list. */
  function back() {
    // Do not let a late detail response reopen a screen the member just left.
    background.current?.abort();
    setDetail(undefined);
    retry.current = undefined;
    setError('');
    setNotice('');
  }

  /** Open one event's detail. */
  function open(id: string) {
    void run(
      signal => api.detail(id, signal),
      event => {
        setDetail(event);
        setItems(old => old.map(row => row.id === event.id ? event : row));
      },
      () => open(id),
    );
  }

  return {
    items,
    period,
    changePeriod,
    detail,
    rsvps,
    busy,
    error,
    denied,
    hasMore: Boolean(cursor),
    notice,
    back,
    open,
    create,
    update,
    cancelEvent,
    answer,
    startCall,
    notifyEveryone,
    starting,
    canRetry: Boolean(retry.current),
    retry: () => retry.current?.(),
    refresh: () => {
      void load();
    },
    more: () => {
      if (cursor) void load(cursor);
    },
  };
}
