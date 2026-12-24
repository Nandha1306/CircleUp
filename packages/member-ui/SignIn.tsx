import React, { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MemberSession } from './session';
import { WaitingForParent } from './WaitingForParent';

export interface SignInControls {
  Line: React.ComponentType<{ text: string }>;
  Field: React.ComponentType<{ label: string; value: string; change(value: string): void }>;
  Button: React.ComponentType<{ label: string; disabled: boolean; press(): void }>;
}

/** Shared real member sign-in form; browser and native pass their existing visual controls. */
export function MemberSignIn({ origin, platform, Line, Field, Button, children, ended }: SignInControls & {
  origin: string; platform: 'web' | 'mobile'; children(session: MemberSession): ReactNode;
  ended?(): void;
}) {
  const [, render] = useState(0);
  const onEnd = useRef(ended);
  onEnd.current = ended;
  const session: MemberSession = useMemo(() => new MemberSession({ origin, platform, changed: () => {
    if (!session.identity) onEnd.current?.();
    render(value => value + 1);
  } }), [origin, platform]);
  const [restoring, setRestoring] = useState(platform === 'web');
  useEffect(() => {
    void session.restore().finally(() => setRestoring(false));
    return () => session.dispose(false);
  }, [session]);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [dob, setDob] = useState('');
  const [region, setRegion] = useState('IN');
  const [message, say] = useState('');
  const [busy, working] = useState(false);
  const run = async (action: () => Promise<void>) => {
    working(true); say('');
    try { await action(); }
    catch (error) { say(error instanceof Error ? error.message : 'Request failed'); }
    finally { working(false); }
  };
  if (session.identity) return <>
    <Line text={'Signed in · ' + session.identity.email} />
    <Button label="Sign out" disabled={busy} press={() => void run(() => session.logout())} />
    {session.waiting ? <WaitingForParent {...{ session, Line, Field, Button }} /> : children(session)}
  </>;
  if (restoring) return <Line text="Opening your account…" />;
  return <>
    <Line text="Member sign-in · use your delivered email code" />
    <Field label="Email" value={email} change={setEmail} />
    <Button label="Request code" disabled={busy} press={() => void run(async () => { await session.request(email); say('Code requested. Check your configured mailbox.'); })} />
    <Field label="Verification code" value={code} change={setCode} />
    <Line text="New account only: complete the following profile fields." />
    <Field label="Display name" value={name} change={setName} />
    <Field label="Date of birth (YYYY-MM-DD)" value={dob} change={setDob} />
    <Field label="Country code" value={region} change={setRegion} />
    <Button label="Verify and sign in" disabled={busy} press={() => void run(async () => {
      await session.verify(email, code,
        name || dob ? { displayName: name, dateOfBirth: dob, region, consentVersion: 'v1' } : undefined);
      // Do not leave the previous member's code or profile in the form after logout.
      setCode('');
      setName('');
      setDob('');
      setEmail('');
    })} />
    {message && <Line text={message} />}
  </>;
}
