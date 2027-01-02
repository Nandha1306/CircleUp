import { useEffect, useMemo, useState } from 'react';
import type { MemberSessionAccess } from '../member-ui/session';

export type CircleFeature = 'calls' | 'chat' | 'events' | 'expenses' | 'location' | 'media';
export type FeatureVisibility = Record<CircleFeature, boolean>;
export type FeatureOrigins = Record<CircleFeature, string>;

const endpoints: Record<CircleFeature, string> = {
  calls: 'calls',
  chat: 'messages',
  events: 'events',
  expenses: 'expenses',
  location: 'location',
  media: 'media',
};

export const allFeaturesAvailable: FeatureVisibility = {
  calls: true,
  chat: true,
  events: true,
  expenses: true,
  location: true,
  media: true,
};

/** Check the six member-facing policies without hiding a feature on an unknown answer. */
export function useFeatureAvailability(
  groupId: string,
  session: MemberSessionAccess | undefined,
  origins: FeatureOrigins,
  refresh: number,
  status?: string,
): FeatureVisibility {
  const requests = useMemo(
    () => (Object.keys(endpoints) as CircleFeature[]).map(feature => ({
      feature,
      url: `${origins[feature].replace(/\/+$/, '')}/v1/groups/${encodeURIComponent(groupId)}/${endpoints[feature]}/availability`,
    })),
    [
      groupId,
      origins.calls,
      origins.chat,
      origins.events,
      origins.expenses,
      origins.location,
      origins.media,
    ],
  );
  const [stored, setStored] = useState<{ key: string; value: FeatureVisibility }>({
    key: '',
    value: allFeaturesAvailable,
  });
  const identityKey = session?.identity
    ? session.identity.userId + '/' + session.identity.sessionId
    : '';
  const scopeKey = groupId + '/' + identityKey + '/' + (status ?? '');

  useEffect(() => {
    setStored({ key: scopeKey, value: allFeaturesAvailable });
    if (!groupId || !session?.identity) return;
    const memberSession = session;

    let active = true;
    let running = false;
    let controller: AbortController | undefined;

    async function check() {
      if (!active || running || !memberSession.identity) return;

      running = true;
      const identity = memberSession.identity;
      const currentLogin = () => memberSession.identity?.userId === identity.userId &&
        memberSession.identity?.sessionId === identity.sessionId;
      controller = new AbortController();
      const signal = controller.signal;
      const timeout = setTimeout(() => controller?.abort(), 8_000);

      try {
        const token = await memberSession.access(signal);
        if (!active) return;
        if (signal.aborted) {
          if (currentLogin()) setStored({ key: scopeKey, value: allFeaturesAvailable });
          return;
        }
        if (!currentLogin()) return;

        const results = await Promise.all(requests.map(async request => {
          try {
            const response = await fetch(request.url, {
              method: 'GET',
              credentials: 'omit',
              cache: 'no-store',
              signal,
              headers: { Authorization: 'Bearer ' + token },
            });
            if (!response.ok) return undefined;
            const value = await response.json() as { enabled?: unknown };
            return typeof value.enabled === 'boolean' ? [request.feature, value.enabled] as const : undefined;
          } catch {
            return undefined;
          }
        }));

        if (!active) return;
        if (signal.aborted) {
          if (currentLogin()) setStored({ key: scopeKey, value: allFeaturesAvailable });
          return;
        }
        if (!currentLogin()) return;

        const next = { ...allFeaturesAvailable };
        for (const result of results) {
          if (result) next[result[0]] = result[1];
        }
        setStored({ key: scopeKey, value: next });
      } catch {
        // Authentication, network and server failures leave every feature available.
        if (active && currentLogin()) setStored({ key: scopeKey, value: allFeaturesAvailable });
      } finally {
        clearTimeout(timeout);
        if (controller?.signal === signal) controller = undefined;
        running = false;
      }
    }

    void check();
    const timer = setInterval(() => void check(), 30_000);

    return () => {
      active = false;
      clearInterval(timer);
      controller?.abort();
    };
  }, [groupId, identityKey, refresh, requests, scopeKey, session]);

  return stored.key === scopeKey ? stored.value : allFeaturesAvailable;
}
