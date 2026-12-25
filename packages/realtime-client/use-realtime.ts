import { useEffect } from 'react';
import type { RealtimeClient } from './client.js';

/** A memoized actor-specific client is shared by both React web and React Native hosts. */
export function useRealtime(client: RealtimeClient, groupIds: readonly string[]): void {
  const groups = [...new Set(groupIds)].sort().join(',');

  useEffect(() => {
    client.connect();
    return () => client.close();
  }, [client]);

  useEffect(() => {
    const ids = groups ? groups.split(',') : [];
    for (const groupId of ids) client.subscribe(groupId);

    return () => {
      for (const groupId of ids) client.unsubscribe(groupId);
    };
  }, [client, groups]);
}
