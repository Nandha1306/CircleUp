import { useEffect, useState } from 'react';

/** Browser connectivity is a hint; retry stays manual and drafts remain in their owning forms. */
export function OfflineNotice() {
  const [offline, setOffline] = useState(!navigator.onLine);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    addEventListener('online', update);
    addEventListener('offline', update);
    return () => {
      removeEventListener('online', update);
      removeEventListener('offline', update);
    };
  }, []);
  if (!offline) return null;
  return <aside className="offline-notice" role="status">
    <strong>You’re offline</strong>
    <p>Your current drafts stay here. Reconnect, then press Send or retry the action. Messages do not send automatically.</p>
    <button type="button" onClick={() => setOffline(!navigator.onLine)}>Check connection</button>
  </aside>;
}
