import { useEffect, useMemo, useRef, useState } from 'react';
import type { MemberSessionAccess } from '../member-ui/session';
import { buildPollInput, canVote, createPollApi, draftFrom, emptyDraft, mergePolls, PollRequestError, pollError, type Draft, type Poll } from './model';

const pollUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type PollProps = {
  groupId: string; groupName: string; origin: string; session: MemberSessionAccess; version: number;
  initialPollId?: string; initialPollRequest?: number; readOnly?: boolean;
};

/** A screen instance belongs to one session and circle. Cancel all work when either changes. */
export function usePollScreen({ groupId, origin, session, version, initialPollId, initialPollRequest }: PollProps, makeKey: () => string) {
  const api = useMemo(() => createPollApi({ groupId, origin, session }), [groupId, origin, session]);
  const [items, setItems] = useState<Poll[]>([]);
  const [detail, setDetail] = useState<Poll>();
  const [selected, select] = useState(() =>
    initialPollRequest !== undefined && initialPollId && pollUuid.test(initialPollId)
      ? initialPollId
      : '',
  );
  const [editing, edit] = useState(false);
  const [confirming, confirm] = useState(false);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);
  const [removed, setRemoved] = useState(false);
  const [error, setError] = useState('');
  const [readError, setReadError] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [pages, setPages] = useState(1);
  const [revision, refresh] = useState(0);
  const [now, setNow] = useState(Date.now);
  const mounted = useRef(false);
  const writing = useRef<AbortController | undefined>(undefined);
  const reading = useRef<AbortController | undefined>(undefined);
  const keys = useRef(new Map<string, { fingerprint: string; key: string }>());

  useEffect(() => {
    if (initialPollRequest === undefined || !initialPollId || !pollUuid.test(initialPollId)) return;
    setDetail(previous => (previous?.id === initialPollId ? previous : undefined));
    confirm(false);
    select(initialPollId);
    edit(false);
  }, [initialPollRequest, initialPollId]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      writing.current?.abort();
      writing.current = undefined;
      keys.current.clear();
    };
  }, [api]);

  useEffect(() => {
    if (writing.current) return;
    const controller = new AbortController();
    reading.current = controller;
    const { signal } = controller;
    setLoading(true);
    setReadError('');
    void (async () => {
      let next: string | undefined;
      let loaded: Poll[] = [];
      for (let page = 0; page < pages; page++) {
        const result = await api.list(next, signal);
        loaded = mergePolls(loaded, result.items);
        next = result.nextCursor;
        if (!next) break;
      }
      const current = selected ? await api.detail(selected, signal) : undefined;
      if (signal.aborted) return;
      setItems(loaded);
      setHasMore(Boolean(next));
      setDetail(current);
      setDenied(false);
    })().catch(reason => {
      if (signal.aborted) return;
      if (reason instanceof PollRequestError && (reason.status === 401 || reason.status === 403)) {
        writing.current?.abort();
        setDenied(true);
        setRemoved(reason.status === 403 && !reason.credential);
        setItems([]);
        setDetail(undefined);
      }
      setReadError(pollError(reason));
    }).finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [api, pages, selected, version, revision, busy]);

  // Wake at the nearest deadline so a screen left open cannot keep voting enabled.
  useEffect(() => {
    const deadlines = [...items, ...(detail ? [detail] : [])]
      .filter(poll => poll.state === 'open')
      .map(poll => Date.parse(poll.closesAt)).filter(value => value > now);
    if (!deadlines.length) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(2147483647, Math.max(1, Math.min(...deadlines) - Date.now())));
    return () => clearTimeout(timer);
  }, [items, detail, now]);

  function change<K extends keyof Draft>(field: K, value: Draft[K]) {
    keys.current.delete('create');
    setDraft(previous => ({ ...previous, [field]: value }));
    setError('');
  }
  function setMode(value: boolean) {
    if (writing.current) return;
    confirm(false);
    edit(value);
    setError('');
    if (!value) setDraft(emptyDraft());
  }
  function open(id: string) {
    if (writing.current) return;
    setDetail(undefined);
    confirm(false);
    setError('');
    select(id);
  }
  function back() {
    if (writing.current) return;
    select('');
    setDetail(undefined);
    confirm(false);
    setError('');
  }
  /** Open New poll filled in from an earlier one ("Vote again" and "Ask again"). */
  function again(poll: Poll) {
    if (writing.current) return;
    keys.current.delete('create');
    back();
    setDraft(draftFrom(poll));
    edit(true);
  }
  function askClose(value: boolean) {
    if (writing.current) return;
    confirm(value);
    setError('');
  }
  async function write(operation: string, input: unknown, run: (key: string, signal: AbortSignal) => Promise<Poll>, success: (poll: Poll) => void) {
    if (writing.current) return;
    const controller = new AbortController();
    writing.current = controller;
    reading.current?.abort();
    const fingerprint = JSON.stringify(input);
    let receipt = keys.current.get(operation);
    if (!receipt || receipt.fingerprint !== fingerprint) {
      receipt = { fingerprint, key: makeKey() };
      keys.current.set(operation, receipt);
    }
    setBusy(true);
    setError('');
    try {
      const poll = await run(receipt.key, controller.signal);
      if (!mounted.current || controller.signal.aborted) return;
      keys.current.delete(operation);
      setItems(previous => mergePolls(previous, [poll]));
      success(poll);
      refresh(value => value + 1);
    } catch (reason) {
      if (!mounted.current || controller.signal.aborted) return;
      if (reason instanceof PollRequestError && (reason.status === 401 ||
          (reason.status === 403 && (reason.credential || !operation.startsWith('close'))))) {
        writing.current?.abort();
        setDenied(true);
        setRemoved(reason.status === 403 && !reason.credential);
        setItems([]);
        setDetail(undefined);
      }
      if (reason instanceof PollRequestError && reason.status === 403 && !reason.credential && operation.startsWith('close')) {
        confirm(false);
        refresh(value => value + 1);
      }
      setError(pollError(reason, operation.startsWith('close')));
    } finally {
      if (writing.current === controller) {
        writing.current = undefined;
        if (mounted.current) setBusy(false);
      }
    }
  }
  function submit() {
    try {
      const input = buildPollInput(draft);
      void write('create', input, (key, signal) => api.create(input, key, signal), poll => {
        edit(false);
        setDraft(emptyDraft());
        select(poll.id);
        setDetail(poll);
      });
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Check the poll details.'); }
  }
  function vote(optionId: string) {
    if (!detail || !canVote(detail) || !detail.options.some(option => option.id === optionId)) return;
    const id = detail.id;
    void write('vote/' + id, optionId, (key, signal) => api.vote(id, optionId, key, signal), setDetail);
  }
  function close() {
    if (!detail || !confirming || !canVote(detail)) return;
    const id = detail.id;
    void write('close/' + id, id, (key, signal) => api.close(id, key, signal), poll => {
      setDetail(poll);
      confirm(false);
    });
  }
  return {
    items, detail, selected, editing, confirming, draft, loading, busy, denied, removed, error: error || readError, hasMore, now,
    change, edit: setMode, again, open, back, askClose, submit, vote, close,
    refresh: () => refresh(value => value + 1),
    more: () => { if (!loading && !busy && hasMore) setPages(value => value + 1); },
  };
}
