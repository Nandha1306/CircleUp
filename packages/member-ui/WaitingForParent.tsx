import React, { useEffect, useState } from 'react';
import type { SignInControls } from './SignIn';
import type { MemberSession } from './session';
import { approvalError } from './approval-message';

export function WaitingForParent({ session, Line, Field, Button }: Pick<SignInControls, 'Line' | 'Field' | 'Button'> & {
  session: MemberSession;
}) {
  const [email, setEmail] = useState('');
  const [requests, setRequests] = useState<{ id: string; email: string; expiresAt?: string }[]>([]);
  const [message, say] = useState('');
  const [busy, setBusy] = useState(false);

  /** Show only pending links; an active parent link cannot be cancelled by the teen. */
  async function reload() {
    const view = await session.guardianship();
    setRequests(view.guardians.filter(request => request.status === 'PENDING'));
  }

  useEffect(() => {
    void reload().catch(error => say(approvalError(error)));
  }, [session]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    say('');

    try {
      await action();
    } catch (error) {
      say(approvalError(error));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <Line text="Your account is waiting for a parent. They must sign in with exactly this email address. No email is sent." />
    <Field label="Parent email" value={email} change={setEmail} />
    <Button label="Ask parent" disabled={busy} press={() => void run(async () => {
      await session.askParent(email);
      await reload();
      say('Request sent. No email was sent.');
    })} />
    {requests.map(request => <React.Fragment key={request.id}>
      <Line text={`${request.email} · Expires ${request.expiresAt ? new Date(request.expiresAt).toLocaleDateString() : 'soon'}`} />
      <Button label="Cancel request" disabled={busy} press={() => void run(async () => {
        await session.endLink(request.id);
        await reload();
      })} />
    </React.Fragment>)}
    <Button label="Check again" disabled={busy} press={() => void run(async () => {
      if (await session.checkApproval()) say('Parent approval received. Opening your account…');
      else say('Still waiting for your parent.');
    })} />
    {message && <Line text={message} />}
  </>;
}
