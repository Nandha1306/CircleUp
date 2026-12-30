import React, { useEffect, useRef, useState } from 'react';
import type { MemberSessionAccess } from '../member-ui/session';
import { memberName, type NamedMember } from '../member-ui/names';
import type { SignInControls } from '../member-ui/SignIn';

/** Something a member can report from the circle screen. */
type Target = { targetType: 'group' | 'user'; targetId: string; label: string };

const messages: Record<string, string> = {
  ALREADY_REPORTED: 'You already reported this. An admin will look at it.',
  TOO_MANY_REPORTS: 'You sent many reports today. Please try again tomorrow.',
};

export const reportReasons = [
  'Unwanted messages or calls',
  'Pretending to be someone else',
  'May be under age',
  'Something else',
];

/** The single text the server stores: the chosen reason, plus anything the reporter added. */
export function reportText(choice: string, more: string): string {
  return (more.trim() ? choice + ': ' + more.trim() : choice).slice(0, 1000);
}

/** Report the open circle or one of its members to the admins. */
export function Report({
  Button,
  Field,
  Line,
  origin,
  session,
  circle,
  members,
  blocked = [],
  block,
}: Pick<SignInControls, 'Button' | 'Field' | 'Line'> & {
  origin: string;
  session: MemberSessionAccess;
  circle: { id: string; name: string };
  members: NamedMember[];
  /** People already blocked, who are not offered for blocking again. */
  blocked?: string[];
  block?(userId: string): Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<Target>();
  const [choice, setChoice] = useState('');
  const [reason, setReason] = useState('');
  /** The person just reported, offered for blocking. */
  const [sent, setSent] = useState<Target>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  // Kept while the text is unchanged, so pressing Send again after a timeout is safe.
  const key = useRef('');
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  /** Go back to the single closed button. */
  function close(text = '') {
    setOpen(false);
    setTarget(undefined);
    setChoice('');
    setSent(undefined);
    setReason('');
    setMessage(text);
    key.current = '';
  }

  /** Send the report; the other person is never told. */
  async function send() {
    if (!target || busy) return;

    setBusy(true);
    setMessage('');
    key.current ||= `report-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

    try {
      const response = await fetch(origin + '/v1/reports', {
        method: 'POST',
        credentials: 'omit',
        headers: {
          Authorization: 'Bearer ' + (await session.access()),
          'Content-Type': 'application/json',
          'Idempotency-Key': key.current,
        },
        body: JSON.stringify({
          targetType: target.targetType,
          targetId: target.targetId,
          reason: reportText(choice, reason),
        }),
      });
      const problem = response.ok
        ? undefined
        : ((await response.json().catch(() => ({}))) as { code?: string });

      if (!mounted.current) return;

      if (response.ok) {
        close('Report sent. An admin will look at it. Nobody else is told.');
        if (target.targetType === 'user') setSent(target);
      }
      else setMessage(messages[problem?.code ?? ''] ?? 'Could not send the report. Please try again.');
    } catch {
      if (mounted.current) setMessage('Could not send the report. Please try again.');
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  const targets: Target[] = [
    { targetType: 'group', targetId: circle.id, label: 'this circle' },
    ...members
      .filter(member => member.userId !== session.identity?.userId)
      .map(member => ({
        targetType: 'user' as const,
        targetId: member.userId,
        label: memberName(members, member.userId),
      })),
  ];

  /** Block the person just reported. */
  async function blockReported(person: Target) {
    setBusy(true);

    try {
      await block?.(person.targetId);
      if (mounted.current) close(person.label + ' is blocked.');
    } catch {
      if (mounted.current) setMessage('Could not block ' + person.label + '. Please try again.');
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <>
      {!open && <Button label="Report a problem" disabled={busy} press={() => setOpen(true)} />}

      {open && !target && (
        <>
          <Line text="Who or what do you want to report?" />
          {targets.map(item => (
            <Button
              key={item.targetId}
              label={'Report ' + item.label}
              disabled={busy}
              press={() => setTarget(item)}
            />
          ))}
          <Button label="Cancel report" disabled={busy} press={() => close()} />
        </>
      )}

      {open && target && (
        <>
          <Line text={'What is wrong with ' + target.label + '?'} />
          {reportReasons.map(item => (
            <Button
              key={item}
              label={item === choice ? item + ' (chosen)' : item}
              disabled={busy}
              press={() => {
                setChoice(item);
                key.current = '';
              }}
            />
          ))}
          <Field
            label="Tell us more, if you want"
            value={reason}
            change={value => {
              setReason(value.slice(0, 1000));
              key.current = '';
            }}
          />
          <Button label="Send report" disabled={busy || !choice} press={() => void send()} />
          <Button label="Cancel report" disabled={busy} press={() => close()} />
        </>
      )}

      {busy && <Line text="Working…" />}
      {message !== '' && <Line text={message} />}
      {sent && block && !blocked.includes(sent.targetId) && (
        <Button label={'Block ' + sent.label + ' too'} disabled={busy} press={() => void blockReported(sent)} />
      )}
    </>
  );
}
