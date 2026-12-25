import { useCallback, useEffect, useRef, useState } from 'react';
import { newAttempt, type MediaClient, type MediaFolder } from './index';

/** True when this user is the group owner. */
export function ownsGroup(ownerId?: string, userId?: string): boolean {
  return Boolean(ownerId && userId && ownerId === userId);
}

// Each failed operation keeps its key only for an identical retry.
export class FolderOperationKeys {
  private keys = new Map<string, string>();

  /** Get the retry key for this exact operation, creating it on first use. */
  key(operation: string, payload: unknown) {
    const identity = JSON.stringify([operation, payload]);
    let key = this.keys.get(identity);

    if (!key) {
      key = newAttempt().reservationKey;
      this.keys.set(identity, key);
    }

    return key;
  }

  /** Forget the key after success so the next action gets a new one. */
  complete(operation: string, payload: unknown) {
    this.keys.delete(JSON.stringify([operation, payload]));
  }

  /** Forget all keys. */
  clear() {
    this.keys.clear();
  }
}

/** React state and actions for one group's folders. */
export function useFolders(client: MediaClient, group: string, active = true) {
  const [items, setItems] = useState<MediaFolder[]>([]);
  const [next, setNext] = useState<string>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const lifetime = useRef(new AbortController());
  const revision = useRef(0);
  const running = useRef(false);
  const keys = useRef(new FolderOperationKeys());

  /** Load the first page of folders, or append the next one. */
  const refresh = useCallback(
    async (cursor?: string) => {
      if (!active) return;
      const signal = lifetime.current.signal;
      const version = ++revision.current;

      setLoading(true);

      try {
        const page = await client.folders(group, cursor, signal);

        if (signal.aborted || version !== revision.current) return;

        setItems(current =>
          cursor
            ? [
                ...new Map(
                  [...current, ...page.items].map(item => [item.id, item])
                ).values()
              ]
            : page.items
        );

        setNext(page.nextCursor);
        setError('');
      } catch (reason) {
        if (signal.aborted || version !== revision.current) return;

        if ([401, 403, 404].includes((reason as { status?: number })?.status ?? 0)) {
          setItems([]);
          setNext(undefined);
        }

        setError(reason instanceof Error ? reason.message : 'Cannot load folders.');
      } finally {
        if (!signal.aborted && version === revision.current) setLoading(false);
      }
    },
    [client, group, active]
  );

  useEffect(() => {
    keys.current.clear();
  }, [client, group]);

  useEffect(() => {
    lifetime.current = new AbortController();
    running.current = false;
    setItems([]);
    setNext(undefined);
    setError('');
    setBusy(false);
    setLoading(false);
    if (active) void refresh();

    return () => {
      lifetime.current.abort();
      ++revision.current;
    };
  }, [refresh, active]);

  /** Cancel running work and empty the list. */
  const clear = useCallback(() => {
    lifetime.current.abort();
    lifetime.current = new AbortController();
    ++revision.current;
    running.current = false;
    setItems([]);
    setNext(undefined);
    setLoading(false);
    setBusy(false);
    setError('');
  }, []);

  /** Run one folder change with its retry key, then reload. */
  async function mutate(
    operation: string,
    payload: unknown,
    perform: (key: string, signal: AbortSignal) => Promise<unknown>
  ) {
    if (!active || running.current) return false;
    const signal = lifetime.current.signal;

    if (signal.aborted) return false;
    running.current = true;
    setBusy(true);
    setError('');
    ++revision.current;
    const key = keys.current.key(operation, payload);

    try {
      await perform(key, signal);
      if (signal.aborted) return false;
      keys.current.complete(operation, payload);
      await refresh();

      return !signal.aborted;
    } catch (reason) {
      if (!signal.aborted) {
        setError(reason instanceof Error ? reason.message : 'Cannot update folder.');
      }

      return false;
    } finally {
      if (!signal.aborted) {
        running.current = false;
        setBusy(false);
      }
    }
  }

  return { items, next, error, loading, busy, refresh, clear, mutate };
}
