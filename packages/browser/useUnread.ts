import { useCallback, useEffect, useState } from 'react';
import { api } from './api';

/** Unread notifications for the menu: read at start, every minute while visible, and on demand. */
export function useUnread(ready: boolean) {
  const [unread, setUnread] = useState(0);

  const refresh = useCallback(() => {
    if (document.hidden) return;

    // A failed read keeps the last number; the inbox itself reports real problems.
    void api<{ count: number }>('/notifications/unread-count').then(page => setUnread(page.count), () => {});
  }, []);

  useEffect(() => {
    if (!ready) return;
    refresh();
    const timer = setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [ready, refresh]);

  return { unread, refresh };
}
