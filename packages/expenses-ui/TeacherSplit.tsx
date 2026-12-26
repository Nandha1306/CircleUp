import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { MemberSessionAccess } from '../member-ui/session';
import { createExpenseApi, type TeacherSplitContext } from './api';
import type { ExpenseControls } from './Expenses';
import { expenseInput, type ExpenseDraft } from './form';
import { ExpenseRequestError } from './model';
import { definitiveSplitFailure, reconcileStudents, SplitAttempts } from './teacher-split-state';

/** Open a teacher-only split form for one class. The server decides access on every call. */
export function TeacherSplit(props: ExpenseControls & {
  origin: string;
  groupId: string;
  session: MemberSessionAccess;
  discover?: boolean;
  discoverVersion?: number;
  onSaved?: () => void;
}) {
  const identity = props.session.identity;
  return <TeacherSplitScreen
    key={`${props.groupId}:${identity?.sessionId}:${identity?.userId}`}
    {...props}
  />;
}

function TeacherSplitScreen({ origin, groupId, session, Button, Field, Line, discover, discoverVersion, onSaved }: ExpenseControls & {
  origin: string;
  groupId: string;
  session: MemberSessionAccess;
  discover?: boolean;
  discoverVersion?: number;
  onSaved?: () => void;
}) {
  const api = useMemo(() => createExpenseApi({ origin, groupId, session }), [origin, groupId, session]);
  const selfId = session.identity?.userId ?? '';
  const [open, setOpen] = useState(false);
  const [available, setAvailable] = useState(false);
  const [context, setContext] = useState<TeacherSplitContext>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<ExpenseDraft>({
    description: '', payerId: selfId, total: '', mode: 'equal', participants: {},
  });
  const lifetime = useRef<AbortController | undefined>(undefined);
  const pending = useRef(new SplitAttempts());
  const writing = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => {
      controller.abort();
      pending.current.clear();
    };
  }, [api]);

  // Ordinary expense screens stay usable even if the school lookup is denied or unavailable.
  useEffect(() => {
    if (!discover) return;
    const controller = new AbortController();
    setAvailable(false);
    api.context(controller.signal).then(
      result => {
        if (!controller.signal.aborted && /^[A-Z]{3}$/.test(result.currency) && Array.isArray(result.students)) {
          setAvailable(true);
        }
      },
      () => {},
    );
    return () => controller.abort();
  }, [api, discover, discoverVersion]);

  useEffect(() => {
    if (!open) return;
    const signal = lifetime.current!.signal;
    setBusy(true);
    setMessage('');
    api.context(signal).then(result => {
      if (signal.aborted) return;
      if (!/^[A-Z]{3}$/.test(result.currency) || !Array.isArray(result.students)) {
        throw new Error('Invalid context');
      }
      setContext(result);
      setDraft(previous => reconcileStudents(previous, result.students));
    }).catch(error => {
      if (!signal.aborted) setMessage(error instanceof ExpenseRequestError && error.status === 403
        ? 'Teacher split access denied.' : 'Could not load the class roster. Try again.');
    }).finally(() => { if (!signal.aborted) setBusy(false); });
  }, [open, api]);

  async function save() {
    const signal = lifetime.current?.signal;
    if (!context || !signal || signal.aborted || writing.current) return;
    const members = [{ userId: selfId }, ...context.students];
    const result = expenseInput(draft, members, context.currency);
    if ('error' in result) {
      setMessage(result.error);
      return;
    }
    const fingerprint = JSON.stringify(result.input);
    const key = pending.current.keyFor(fingerprint, () => globalThis.crypto?.randomUUID?.() ??
      'teacher-split-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2));
    writing.current = true;
    setBusy(true);
    setMessage('');
    try {
      await api.split(result.input, key, signal);
      if (signal.aborted) return;
      pending.current.completed(fingerprint);
      setDraft({ description: '', payerId: selfId, total: '', mode: 'equal', participants: {} });
      setMessage('Teacher split saved.');
      onSaved?.();
    } catch (error) {
      if (signal.aborted) return;
      const status = error instanceof ExpenseRequestError ? error.status : 503;
      const definitive = definitiveSplitFailure(status);
      pending.current.failed(fingerprint, status);
      if (status === 403 || status === 401) {
        setContext(undefined);
        setMessage('Teacher split access denied. Reopen the form to check access.');
      } else {
        setMessage(definitive ? 'Split rejected. Check the details and try again.'
          : 'The result is uncertain. Retry the same details to safely check the request.');
      }
    } finally {
      writing.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  if (!open) return discover && !available ? null
    : <Button label="Split class cost" disabled={false} press={() => setOpen(true)} />;
  return <>
    {busy && <Line text="Loading or saving teacher split…" />}
    {message && <Line text={message} />}
    {context?.students.length === 0 && <Line text="No joined students are available for this class." />}
    {context && context.students.length > 0 && <>
      <Field label="Class cost description" value={draft.description}
        change={description => setDraft({ ...draft, description })} />
      <Field label={`Class total (${context.currency})`} value={draft.total}
        change={total => setDraft({ ...draft, total })} />
      <Line text="Payer: You" />
      {(['equal', 'fixed'] as const).map(mode => <Button key={mode}
        label={mode === 'equal' ? 'Split equally' : 'Split by amount'}
        disabled={busy || draft.mode === mode} press={() => setDraft({ ...draft, mode })} />)}
      {context.students.map(student => {
        const row = draft.participants[student.userId] ?? { selected: false, value: '' };
        const update = (change: Partial<typeof row>) => setDraft({
          ...draft, participants: { ...draft.participants, [student.userId]: { ...row, ...change } },
        });
        return <React.Fragment key={student.userId}>
          <Button label={(row.selected ? 'Remove · ' : 'Include · ') + student.displayName}
            disabled={busy} press={() => update({ selected: !row.selected })} />
          {row.selected && draft.mode === 'fixed' && <Field
            label={'Class amount · ' + student.displayName + ' (' + context.currency + ')'} value={row.value}
            change={value => update({ value })} />}
        </React.Fragment>;
      })}
      <Button label="Save split" disabled={busy} press={() => void save()} />
    </>}
    <Button label="Close split" disabled={busy} press={() => {
      setOpen(false);
      setContext(undefined);
      setMessage('');
    }} />
  </>;
}
