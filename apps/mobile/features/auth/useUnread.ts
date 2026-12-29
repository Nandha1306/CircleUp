import { useEffect, useMemo, useState } from 'react';
import { createMobileApi } from './api';
import type { LoginController } from './controller';

/** Unread notifications for the home screen, read again each time that screen is shown. */
export function useUnread(controller: LoginController, baseUrl: string, shown: boolean): number {
  const api = useMemo(() => createMobileApi(baseUrl), [baseUrl]);
  const [unread, setUnread] = useState(0);
  const epoch = controller.sessionEpoch;

  // The next person who signs in on this phone must not see this count.
  useEffect(() => setUnread(0), [epoch]);

  useEffect(() => {
    if (!shown) return;
    let current = true;

    // Without a count the button simply shows no number.
    void controller.accessToken()
      .then(token => api.unread(token))
      .then(count => {
        if (current && controller.sessionEpoch === epoch) setUnread(count);
      })
      .catch(() => {});

    return () => {
      current = false;
    };
  }, [api, controller, epoch, shown]);

  return unread;
}
