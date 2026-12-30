import { useEffect, useRef, useState, type ComponentType } from 'react';

export type NotificationLockApi = {
  notificationLock(childId: string): Promise<{ enabledByMe: boolean; enabled: boolean }>;
  setNotificationLock(childId: string, enabled: boolean): Promise<{ enabledByMe: boolean; enabled: boolean }>;
};

/** One child's parent-owned notification lock, with a fresh Identity-backed status. */
export function NotificationLock({
  childId,
  childName,
  sessionKey,
  api,
  Button,
  Line,
}: {
  childId: string;
  childName: string;
  sessionKey?: string;
  api: NotificationLockApi;
  Button: ComponentType<{ label: string; press: () => void; disabled: boolean }>;
  Line: ComponentType<{ text: string }>;
}) {
  const [held, setHeld] = useState<{
    api: NotificationLockApi;
    childId: string;
    sessionKey?: string;
    value: { enabledByMe: boolean; enabled: boolean };
  }>();
  const [message, say] = useState('Checking notification lock…');
  const [busy, wait] = useState(false);
  const [attempt, retry] = useState(0);
  const generation = useRef(0);
  const state = held?.api === api && held.childId === childId && held.sessionKey === sessionKey
    ? held.value
    : undefined;

  useEffect(() => {
    const current = ++generation.current;
    setHeld(undefined);
    wait(false);
    say('Checking notification lock…');
    void api.notificationLock(childId).then(
      result => {
        if (generation.current === current) {
          setHeld({ api, childId, sessionKey, value: result });
          say('');
        }
      },
    ).catch(error => {
      if (generation.current === current) say(error instanceof Error ? error.message : 'Notification lock status is unavailable.');
    });

    return () => { generation.current++; };
  }, [api, childId, sessionKey, attempt]);

  async function toggle() {
    if (!state || busy) return;
    const current = generation.current;
    wait(true);
    say('');
    try {
      const next = await api.setNotificationLock(childId, !state.enabledByMe);
      if (generation.current !== current) return;
      setHeld({ api, childId, sessionKey, value: next });
      say(next.enabledByMe
        ? `Email and push preferences are locked on for ${childName}. Device permission and delivery still depend on each service.`
        : next.enabled
          ? `Your lock for ${childName} is off. Another parent still keeps email and push preferences on.`
          : `Your lock for ${childName} is off. The teen can now change the email and push preferences.`);
    } catch (error) {
      if (generation.current === current) say(error instanceof Error ? error.message : 'The notice lock could not be changed.');
    } finally {
      if (generation.current === current) wait(false);
    }
  }

  return <>
    <Line text={message || (state?.enabled
      ? 'Email and push preferences are locked on.'
      : 'Email and push preferences are not locked.')} />
    {state && <Button
      disabled={busy}
      label={state.enabledByMe
        ? 'Unlock email and push preferences'
        : 'Lock email and push preferences on'}
      press={() => void toggle()}
    />}
    {!state && message !== 'Checking notification lock…' && <Button
      disabled={busy}
      label="Retry notification lock status"
      press={() => retry(value => value + 1)}
    />}
  </>;
}
