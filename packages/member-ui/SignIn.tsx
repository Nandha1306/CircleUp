import React, { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MemberSession } from './session';
import { createGuardianApi, ParentLinking } from './guardians';
import { createDeletionApi, DeleteAccount } from './deletion';
import { useResend } from './resend';

/** The visual controls each platform passes in, so one sign-in form works on web and mobile. */
export interface SignInControls {
  Line: React.ComponentType<{ text: string }>;
  Field: React.ComponentType<{
    label: string;
    value: string;
    change(value: string): void;
    multiline?: boolean;
    /** Ask for the digits keyboard; the value stays the typed text. */
    numeric?: boolean;
  }>;
  Button: React.ComponentType<{ label: string; disabled: boolean; press(): void }>;
}

/** Shared real member sign-in form; browser and native pass their existing visual controls. */
export function MemberSignIn({
  origin,
  platform,
  Line,
  Field,
  Button,
  children,
  ended,
}: SignInControls & {
  origin: string;
  platform: 'web' | 'mobile';
  children(session: MemberSession): ReactNode;
  ended?(): void;
}) {
  const [, render] = useState(0);
  const [sessionMessage, setSessionMessage] = useState('');
  const onEnd = useRef(ended);
  const wasWaiting = useRef(false);

  onEnd.current = ended;

  // One session object per server; it asks for a redraw whenever the sign-in state changes.
  const session: MemberSession = useMemo(
    () =>
      new MemberSession({
        origin,
        platform,
        connection: () => render(value => value + 1),
        changed: () => {
          if (session.waitingIdentity) wasWaiting.current = true;
          else if (!session.identity && wasWaiting.current) {
            wasWaiting.current = false;
            setSessionMessage('Your session ended. Sign in again.');
          }

          if (!session.identity && !session.waitingIdentity) onEnd.current?.();
          render(value => value + 1);
        },
      }),
    [origin, platform],
  );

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
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [accepted, setAccepted] = useState(false);
  const resend = useResend();

  /** Run one button action, blocking the buttons and showing any error message. */
  const run = async (action: () => Promise<void>) => {
    working(true);
    say('');

    try {
      await action();
    } catch (error) {
      say(error instanceof Error ? error.message : 'Request failed');
    } finally {
      working(false);
    }
  };

  // Parent-link calls are tied to this login, so a later account cannot receive their results.
  const guardianApi = useMemo(() => {
    const epoch = session.sessionEpoch;

    return createGuardianApi({
      origin,
      platform,
      access: signal => session.guardianAccess(signal),
      refresh: signal => session.refresh(signal),
      current: () => session.sessionEpoch === epoch,
      unauthorized: () => {
        setSessionMessage('Your session ended. Sign in again.');
        session.dispose();
      },
    });
  }, [origin, platform, session, session.sessionEpoch]);

  // A teen waiting for a parent may delete the account, or keep one that is scheduled.
  const deletionApi = useMemo(() => {
    const epoch = session.sessionEpoch;

    return createDeletionApi({
      origin,
      platform,
      email: session.waitingIdentity?.email ?? '',
      access: signal => session.guardianAccess(signal),
      current: () => session.sessionEpoch === epoch,
    });
  }, [origin, platform, session, session.sessionEpoch]);

  if (session.waitingIdentity) {
    return <>
      <Line text={'Waiting for parent approval · ' + session.waitingIdentity.email} />
      <ParentLinking
        key={session.sessionEpoch}
        api={guardianApi}
        waiting
        Line={Line}
        Field={Field}
        Button={Button}
        onActivated={() => render(value => value + 1)}
      />
      <DeleteAccount
        api={deletionApi}
        sessionKey={session.sessionEpoch}
        // A waiting teen cannot join circles; erasure still hands over any they somehow own.
        ownedCircles={async () => []}
        signedOut={notice => session.endWithNotice(notice)}
        Line={Line}
        Field={Field}
        Button={Button}
      />
      <Button label="Sign out" disabled={busy} press={() => void run(() => session.logout())} />
    </>;
  }

  if (session.identity) {
    return <>
      <Line text={'Signed in · ' + session.identity.email} />
      <Button label="Sign out" disabled={busy} press={() => void run(() => session.logout())} />
      {children(session)}
    </>;
  }

  if (restoring) return <Line text="Opening your account…" />;

  /** Ask for a code and show the code step. */
  const requestCode = () =>
    void run(async () => {
      await session.request(email);
      setStep('code');
      setCode('');
      resend.start();
      say('Code requested. Check your configured mailbox.');
    });

  const creating = Boolean(name || dob);

  return <>
    {session.reconnecting && <Line text="Reconnecting to restore your sign-in…" />}
    <Line text="Member sign-in · use your delivered email code" />
    {sessionMessage && <Line text={sessionMessage} />}
    {session.endedNotice && <Line text={session.endedNotice} />}
    {step === 'email' ? (
      <>
        <Field label="Email" value={email} change={setEmail} />
        <Button label="Request code" disabled={busy} press={requestCode} />
      </>
    ) : (
      <>
        <Line text={'Code sent to ' + email} />
        <Field label="Verification code" value={code} change={setCode} />
        <Line text="New account only: complete the following profile fields." />
        <Field label="Display name" value={name} change={setName} />
        <Field label="Date of birth (YYYY-MM-DD)" value={dob} change={setDob} />
        <Field label="Country code" value={region} change={setRegion} />
        {creating && (
          <Button
            label={accepted ? 'Terms and privacy policy accepted' : 'I accept the terms and privacy policy'}
            disabled={busy}
            press={() => setAccepted(!accepted)}
          />
        )}
        <Button
          label="Verify and sign in"
          disabled={busy || (creating && !accepted)}
          press={() =>
            void run(async () => {
              await session.verify(
                email,
                code,
                creating
                  ? { displayName: name, dateOfBirth: dob, region, consentVersion: 'v1' }
                  : undefined,
              );

              // Do not leave the previous member's code or profile in the form after logout.
              setCode('');
              setName('');
              setDob('');
              setEmail('');
              setAccepted(false);
              setStep('email');
            })
          }
        />
        <Button
          label={resend.seconds ? `New code in ${resend.seconds} s` : 'Resend code'}
          disabled={busy || resend.seconds > 0}
          press={requestCode}
        />
        <Button
          label="Use a different email"
          disabled={busy}
          press={() => {
            setStep('email');
            setCode('');
            setAccepted(false);
            say('');
          }}
        />
      </>
    )}
    {message && <Line text={message} />}
  </>;
}
