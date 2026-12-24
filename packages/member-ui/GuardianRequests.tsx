import React, { useEffect, useState } from 'react';
import type { SignInControls } from './SignIn';
import type { MemberSession } from './session';
import { approvalError } from './approval-message';

type GuardianActions = Pick<MemberSession, 'guardianship' | 'answerChild' | 'endLink'>;

export function GuardianRequests({ session, Line, Button, changed }: Pick<SignInControls, 'Line' | 'Button'> & {
  session: GuardianActions;
  changed?(): void;
}) {
  const [view, setView] = useState<Awaited<ReturnType<GuardianActions['guardianship']>>>();
  const [message, say] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, confirm] = useState('');
  const [version, reload] = useState(0);

  useEffect(() => {
    let active = true;
    void session.guardianship()
      .then(result => {
        if (active) setView(result);
      })
      .catch(error => {
        if (active) say(approvalError(error));
      });
    return () => {
      active = false;
    };
  }, [session, version]);

  // Both the relationship list and Family depend on the decision that just changed.
  function refresh() {
    confirm('');
    reload(value => value + 1);
    changed?.();
  }

  async function answer(id: string, decision: 'accept' | 'decline') {
    setBusy(true);
    say('');

    try {
      await session.answerChild(id, decision);
      say(decision === 'accept' ? 'Parent approval saved.' : 'Request declined.');
      refresh();
    } catch (error) {
      say(approvalError(error));
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    say('');

    try {
      await session.endLink(id);
      say('Parent link removed. The teen may lose access if no other parent is linked.');
      refresh();
    } catch (error) {
      say(approvalError(error));
    } finally {
      setBusy(false);
    }
  }

  if (!view) return message ? <Line text={message} /> : <Line text="Loading parent requests…" />;
  if (!view.requests.length && !view.children.length) return message ? <Line text={message} /> : null;

  return <>
    {view.requests.map(item => <React.Fragment key={item.id}>
      <Line text={`${item.child.displayName} · ${item.child.email} · Expires ${item.expiresAt
        ? new Date(item.expiresAt).toLocaleDateString() : 'soon'}`} />
      <Line text="I am this teen’s parent or legal guardian and consent to their CircleUp account and use of group features." />
      <Button label={`Accept ${item.child.displayName}`} disabled={busy} press={() => void answer(item.id, 'accept')} />
      <Button label={`Decline ${item.child.displayName}`} disabled={busy} press={() => void answer(item.id, 'decline')} />
    </React.Fragment>)}
    {view.children.map(item => <React.Fragment key={item.id}>
      <Line text={`${item.child.displayName} · ${item.child.email}`} />
      {confirming !== item.id ? (
        <Button label={`Remove link with ${item.child.displayName}`} disabled={busy} press={() => confirm(item.id)} />
      ) : <>
        <Line text="Removing this link may sign the teen out if no other parent is linked." />
        <Button label="Confirm remove link" disabled={busy} press={() => void remove(item.id)} />
        <Button label="Keep link" disabled={busy} press={() => confirm('')} />
      </>}
    </React.Fragment>)}
    {message && <Line text={message} />}
  </>;
}
