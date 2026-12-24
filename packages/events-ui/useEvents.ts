import { useEffect, useMemo, useRef, useState } from 'react';
import { createEventApi, type Choice, type EventInput, type EventItem } from './api';
import type { MemberSessionAccess } from '../member-ui/session';

type Options = {
  groupId: string;
  origin: string;
  session: MemberSessionAccess;
  version: number;
  makeKey: () => string;
};

export function combinePages(previous: EventItem[], incoming: EventItem[]) {
  const rows = new Map(previous.map(item => [item.id, item]));
  for (const item of incoming) rows.set(item.id, item);
  return [...rows.values()];
}

export function useEvents({ groupId, session, origin, version, makeKey }: Options) {
  const api = useMemo(() => createEventApi({ groupId, session, origin }),
    [groupId, session, origin]);
  const [items, setItems] = useState<EventItem[]>([]);
  const [detail, setDetail] = useState<EventItem>();
  const [cursor, setCursor] = useState<string>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [denied, setDenied] = useState(false);
  const current = useRef<AbortController | undefined>(undefined);
  const retry = useRef<(() => void) | undefined>(undefined);
  const pending = useRef(new Map<string, string>());
  const lastVersion = useRef(version);

  function revoke(status: number) {
    current.current?.abort();
    current.current = undefined;
    pending.current.clear();
    retry.current = undefined;
    setDenied(true);
    setBusy(false);
    setItems([]);
    setDetail(undefined);
    setCursor(undefined);
    setNotice('');
    setError(status === 401 ? 'Your session has expired. Sign in again.' :
      'You no longer have access to events in this circle.');
  }

  // A synchronous lock covers two taps before React renders the disabled controls.
  async function run<T>(
    work: (signal: AbortSignal) => Promise<T>,
    apply: (result: T) => void,
    retryAction?: () => void,
  ) {
    if (current.current || denied) return false;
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
      if (status === 401 || status === 403 || code === 'GROUP_NOT_FOUND') revoke(status ?? 403);
      else if (status === 400) setError('Check the title, place, date and time.');
      else if (status === 404) setError('This event is no longer available.');
      else if (status === 409) setError('The request changed. Review the event and submit again.');
      else setError('Could not reach Events. Please try again.');
      return false;
    } finally {
      if (controller === current.current) {
        current.current = undefined;
        setBusy(false);
      }
    }
  }

  function load(next?: string) {
    return run(signal => api.list(next, signal), page => {
      setItems(old => combinePages(next ? old : [], page.items));
      setCursor(page.nextCursor);
    }, () => { void load(next); });
  }

  useEffect(() => {
    void load();
    return () => {
      current.current?.abort();
      current.current = undefined;
    };
  }, [api]);

  // Membership changes must not cancel a save or replace the user's current page.
  useEffect(() => {
    if (lastVersion.current === version || denied) return;
    lastVersion.current = version;
    const check = new AbortController();
    void api.list(undefined, check.signal).catch(reason => {
      if (!check.signal.aborted && (reason.status === 401 || reason.status === 403 ||
          reason.code === 'GROUP_NOT_FOUND')) revoke(reason.status);
    });
    return () => check.abort();
  }, [api, version, denied]);

  async function create(input: EventInput) {
    const fingerprint = JSON.stringify(input);
    const key = pending.current.get(fingerprint) ?? makeKey();
    pending.current.set(fingerprint, key);
    const saved = await run(signal => api.create(input, key, signal), event => {
      pending.current.delete(fingerprint);
      setDetail(event);
    });
    if (saved) {
      // The new event can appear anywhere in chronological order. Get a fresh cursor.
      void load();
      setNotice('Event created.');
    }
    return saved;
  }

  function answer(choice: Choice) {
    if (!detail) return;
    void run(signal => api.answer(detail.id, choice, signal), event => {
      setDetail(event);
      setItems(old => old.map(row => row.id === event.id ? event : row));
      setNotice('RSVP saved: ' + choice + '.');
    }, () => answer(choice));
  }

  function back() {
    setDetail(undefined);
    retry.current = undefined;
    setError('');
    setNotice('');
  }

  function open(id: string) {
    void run(signal => api.detail(id, signal), event => {
      setDetail(event);
      setItems(old => old.map(row => row.id === event.id ? event : row));
    }, () => open(id));
  }

  return {
    items, detail, busy, error, denied, hasMore: Boolean(cursor), notice, back, open, create, answer,
    retry: () => retry.current?.(),
    refresh: () => { void load(); },
    more: () => { if (cursor) void load(cursor); },
  };
}
