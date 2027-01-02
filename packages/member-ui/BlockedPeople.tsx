import React, { useEffect, useRef, useState } from 'react';
import type { SignInControls } from './SignIn';
import type { MemberSessionAccess } from './session';

/** The Groups block-list contract returns identifiers, so no private names or dates are invented. */
export function BlockedPeople({ session, origin, Line, Button }: Pick<SignInControls, 'Line' | 'Button'> & {
  session: MemberSessionAccess;
  origin: string;
}) {
  const [items, setItems] = useState<{ userId: string }[]>();
  const [message, say] = useState('');
  const [busy, setBusy] = useState(false);
  const [attempt, retry] = useState(0);
  const lifecycle = useRef<AbortController | undefined>(undefined);
  const locked = useRef(false);

  async function request(signal: AbortSignal, userId?: string) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    const timer = setTimeout(cancel, 10000);
    try {
      const identity = session.identity;
      const token = await session.access(controller.signal);
      if (signal.aborted || session.identity !== identity) throw new Error('Session changed');
      const response = await fetch(origin.replace(/\/$/, '') + '/v1/groups/blocks' + (userId ? '/' + encodeURIComponent(userId) : ''), {
        method: userId ? 'DELETE' : 'GET', signal: controller.signal, credentials: 'omit', cache: 'no-store',
        headers: { Authorization: 'Bearer ' + token },
      });
      if (!response.ok || controller.signal.aborted || session.identity !== identity) throw new Error('Request unavailable');
      if (userId) return [];
      const body = await response.json() as { items: { userId: string }[] };
      if (!Array.isArray(body.items) || body.items.some(item => typeof item.userId !== 'string')) throw new Error('Invalid block list');
      return body.items;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    setItems(undefined);
    say('');
    setBusy(false);
    locked.current = false;
    void request(controller.signal).then(result => {
      if (!controller.signal.aborted) setItems(result);
    }, () => {
      if (!controller.signal.aborted) say('Could not load blocked people. Try again.');
    });
    return () => controller.abort();
  }, [session, origin, attempt]);

  async function unblock(userId: string) {
    const controller = lifecycle.current;
    if (!controller || controller.signal.aborted || locked.current) return;
    locked.current = true;
    setBusy(true);
    say('');
    try {
      await request(controller.signal, userId);
      if (controller.signal.aborted) return;
      setItems(previous => previous?.filter(item => item.userId !== userId));
      say('Person unblocked.');
    } catch {
      if (!controller.signal.aborted) say('Could not unblock this person. Try again.');
    } finally {
      if (!controller.signal.aborted) {
        locked.current = false;
        setBusy(false);
      }
    }
  }

  return <>
    <Line text="Their messages are hidden from you, one-to-one calls between you are blocked, and their activity notifications are hidden. They are not told." />
    {!items && !message && <Line text="Loading blocked people…" />}
    {items?.length === 0 && <Line text="No blocked people." />}
    {items?.map((item, index) => <React.Fragment key={item.userId}>
      <Line text={'Blocked person ' + (index + 1)} />
      <Button label={'Unblock person ' + (index + 1)} disabled={busy} press={() => void unblock(item.userId)} />
    </React.Fragment>)}
    {!!message && <Line text={message} />}
    {!items && !!message && <Button label="Try again" disabled={busy} press={() => retry(value => value + 1)} />}
  </>;
}
