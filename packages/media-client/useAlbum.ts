import { useCallback, useEffect, useRef, useState } from 'react';
import { newAttempt, type MediaClient, type Photo } from './index';

// One request lifetime per mounted group. Navigation/logout abort uploads and
// polling; revision checks prevent late responses restoring protected content.
export function useAlbum(client: MediaClient, group: string, active = true, folderId?: string) {
  const [items, setItems] = useState<Photo[]>([]),
    [next, setNext] = useState<string>(),
    [error, setError] = useState('');

  const [eventVersion, setEventVersion] = useState(0);
  const [eventCleared, setEventCleared] = useState(false);

  const [busy, setBusy] = useState(false),
    [deleting, setDeleting] = useState(false),
    [loading, setLoading] = useState(false),
    [progress, setProgress] = useState(0);

  const [source, setSource] = useState<Blob>(),
    [caption, setCaptionValue] = useState('');

  const lifetime = useRef(new AbortController()),
    revision = useRef(0),
    sending = useRef(false),
    processingSince = useRef(0),
    attempt = useRef(newAttempt());

  const deleteActive = useRef(false),
    deleteKeys = useRef(new Map<string, string>()),
    deleted = useRef(new Set<string>());

  const fail = useCallback((reason: unknown) => {
    const status = (reason as { status?: number })?.status;

    if ([401, 403, 404].includes(status ?? 0)) {
      setItems([]);
      setNext(undefined);
      setSource(undefined);
      attempt.current = newAttempt();
    }

    setError(reason instanceof Error ? reason.message : 'Please try again.');
  }, []);

  const refresh = useCallback(
    async (cursor?: string) => {
      if (!active) return;
      const version = ++revision.current;
      setLoading(true);

      try {
        const page = await client.list(group, cursor, lifetime.current.signal, folderId);
        if (version !== revision.current || lifetime.current.signal.aborted) return;
        const fresh = page.items.filter(item => !deleted.current.has(item.id));

        setItems(current =>
          cursor ? [...new Map([...current, ...fresh].map(p => [p.id, p])).values()] : fresh,
        );

        setNext(page.nextCursor);
        setError('');
      } catch (e) {
        if (version === revision.current && !lifetime.current.signal.aborted) fail(e);
      } finally {
        if (version === revision.current) setLoading(false);
      }
    },
    [client, group, active, folderId, fail],
  );

  useEffect(() => {
    setSource(undefined);
    attempt.current = newAttempt();
  }, [client, group]);

  useEffect(() => {
    lifetime.current = new AbortController();
    setItems([]);
    setNext(undefined);
    if (!active) setSource(undefined);
    setError('');
    setBusy(false);
    setDeleting(false);
    sending.current = false;
    deleteActive.current = false;
    deleteKeys.current.clear();
    deleted.current.clear();
    if (active) void refresh();

    return () => {
      ++revision.current;
      lifetime.current.abort();
    };
  }, [refresh, active]);

  useEffect(() => {
    if (!active || !items.some(p => p.status === 'submitted')) {
      processingSince.current = 0;
      return;
    }

    processingSince.current ||= Date.now();

    // Most photos are ready within seconds, so ask often at first and then back off.
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const delay = () => (Date.now() - processingSince.current < 10_000 ? 1000 : 5000);

    /** Ask again only after the last answer arrived, so a slow network cannot discard them all. */
    const poll = async () => {
      await refresh();
      if (!stopped) timer = setTimeout(poll, delay());
    };

    timer = setTimeout(poll, delay());

    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [active, items, refresh]);

  useEffect(() => {
    if (!active) return;
    let alive = true;

    const stop = client.watch(group, {
      snapshot: async (_group, signal) => {
        try {
          return { page: await client.list(group, undefined, signal, folderId) };
        } catch (error) {
          // An unavailable feature clears its view while the authorized group feed stays connected.
          // A later enable event can therefore reload the album without requiring a new login.
          if ([403, 404].includes((error as { status?: number }).status ?? 0)) return { error };
          throw error;
        }
      },
      apply: (_group, value) => {
        if (!alive) return;

        const result = value as {
          page?: Awaited<ReturnType<MediaClient['list']>>;
          error?: unknown;
        };

        ++revision.current;
        setEventCleared(!result.page);
        setEventVersion(v => v + 1);
        if (result.page) {
          setItems(result.page.items.filter(item => !deleted.current.has(item.id)));
          setNext(result.page.nextCursor);
          setError('');
        } else fail(result.error);
        setLoading(false);
      },
      clear: () => {
        if (alive) {
          ++revision.current;
          setEventCleared(true);
          setEventVersion(v => v + 1);
          fail({ status: 403 });
        }
      },
    });

    return () => {
      alive = false;
      stop?.();
    };
  }, [client, group, active, folderId, fail]);

  /** Choose a new photo and start a fresh upload attempt. */
  function select(blob?: Blob) {
    if (sending.current) return;
    setSource(blob);
    attempt.current = newAttempt();
    setProgress(0);
    setError('');
  }

  /** Change the caption, which also needs a fresh upload attempt. */
  function setCaption(value: string) {
    if (sending.current) return;
    setCaptionValue(value);
    attempt.current = newAttempt();
  }

  /** Upload the selected photo and refresh the album. */
  async function upload() {
    if (!source || sending.current || deleteActive.current || !active) return;
    const signal = lifetime.current.signal;
    sending.current = true;
    setBusy(true);
    setError('');

    try {
      await client.upload(
        group,
        source,
        caption,
        attempt.current,
        value => {
          if (!signal.aborted) setProgress(value);
        },
        signal,
      );

      if (signal.aborted) return;
      setSource(undefined);
      setCaptionValue('');
      attempt.current = newAttempt();
      await refresh();
    } catch (e) {
      if (!signal.aborted) fail(e);
    } finally {
      if (!signal.aborted) {
        sending.current = false;
        setBusy(false);
      }
    }
  }

  /** Delete a photo, reusing its key when the member tries again. */
  async function remove(id: string) {
    if (deleteActive.current || sending.current || !active) return;
    const signal = lifetime.current.signal;
    deleteActive.current = true;
    setDeleting(true);
    setError('');
    const key = deleteKeys.current.get(id) ?? newAttempt().reservationKey;
    deleteKeys.current.set(id, key);
    ++revision.current;

    try {
      await client.remove(group, id, key, signal);
      if (signal.aborted) return;
      deleted.current.add(id);
      deleteKeys.current.delete(id);
      setItems(current => current.filter(item => item.id !== id));
      setNext(undefined);
      await refresh();
    } catch (e) {
      if (!signal.aborted) {
        const status = (e as { status?: number })?.status;
        if (status === 403) {
          await refresh();
          if (!signal.aborted)
            setError(
              e instanceof Error ? e.message : 'You do not have permission to delete this photo.',
            );
        } else fail(e);
      }
    } finally {
      if (!signal.aborted) {
        deleteActive.current = false;
        setDeleting(false);
      }
    }
  }

  return {
    eventVersion,
    eventCleared,
    items,
    next,
    error,
    busy,
    deleting,
    loading,
    progress,
    source,
    caption,
    select,
    setCaption,
    upload,
    remove,
    refresh,
    fail,
  };
}
