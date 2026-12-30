import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { MemberSessionAccess } from '../member-ui/session';
import { createExpenseApi, type TeacherSplitContext } from './api';
import type { ExpenseControls } from './Expenses';
import { currencyMinor, expenseInput, formatCurrency, type ExpenseDraft } from './form';
import { ExpenseRequestError } from './model';
import { definitiveSplitFailure, reconcileStudents, SplitAttempts } from './teacher-split-state';

/** Keep existing student choices and preselect any student not seen yet. */
function preselectStudents(
  draft: ExpenseDraft,
  students: { userId: string }[],
): ExpenseDraft {
  const reconciled = reconcileStudents(draft, students);
  const participants = { ...reconciled.participants };

  for (const student of students) {
    if (!participants[student.userId]) {
      participants[student.userId] = { selected: true, value: '' };
    }
  }

  return { ...reconciled, participants };
}

/** Build an exact per-student preview label for an equal split without floats. */
function equalSplitPreview(
  total: string,
  currency: string,
  count: number,
): string | undefined {
  if (count <= 0) return undefined;
  const totalMinor = currencyMinor(total, currency);
  if (!totalMinor) return undefined;

  const totalBig = BigInt(totalMinor);
  const countBig = BigInt(count);
  const base = totalBig / countBig;
  const remainder = totalBig % countBig;

  if (remainder === 0n) {
    return `${formatCurrency(base.toString(), currency)} each`;
  }

  return `${formatCurrency((base + 1n).toString(), currency)} or ${formatCurrency(base.toString(), currency)} each`;
}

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
  const [errorKind, setErrorKind] = useState<'load' | 'save'>();
  const [busy, setBusy] = useState(false);
  const [loadVersion, setLoadVersion] = useState(0);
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
    setErrorKind(undefined);
    api.context(signal).then(result => {
      if (signal.aborted) return;
      if (!/^[A-Z]{3}$/.test(result.currency) || !Array.isArray(result.students)) {
        throw new Error('Invalid context');
      }
      setContext(result);
      setDraft(previous => preselectStudents(previous, result.students));
    }).catch(error => {
      if (signal.aborted) return;
      if (error instanceof ExpenseRequestError && error.status === 403) {
        setErrorKind(undefined);
        setMessage('Teacher split access denied.');
      } else {
        setErrorKind('load');
        setMessage("We couldn't load the class roster. Check your connection. Nothing you did is lost.");
      }
    }).finally(() => { if (!signal.aborted) setBusy(false); });
  }, [open, api, loadVersion]);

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
    setErrorKind(undefined);
    try {
      await api.split(result.input, key, signal);
      if (signal.aborted) return;
      pending.current.completed(fingerprint);
      setDraft({
        description: '',
        payerId: selfId,
        total: '',
        mode: 'equal',
        participants: Object.fromEntries(
          context.students.map(student => [student.userId, { selected: true, value: '' }]),
        ),
      });
      setMessage('Teacher split saved.');
      onSaved?.();
    } catch (error) {
      if (signal.aborted) return;
      const status = error instanceof ExpenseRequestError ? error.status : 503;
      const definitive = definitiveSplitFailure(status);
      pending.current.failed(fingerprint, status);
      if (status === 403 || status === 401) {
        setContext(undefined);
        setErrorKind(undefined);
        setMessage('Teacher split access denied. Reopen the form to check access.');
      } else if (definitive) {
        setErrorKind(undefined);
        setMessage('Split rejected. Check the details and try again.');
      } else {
        setErrorKind('save');
        setMessage("We couldn't save the split. Check your connection. Nothing you did is lost.");
      }
    } finally {
      writing.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  const selectedCount = context
    ? context.students.filter(student => draft.participants[student.userId]?.selected).length
    : 0;
  const preview = context && draft.mode === 'equal'
    ? equalSplitPreview(draft.total, context.currency, selectedCount)
    : undefined;

  if (!open) return discover && !available ? null
    : <Button label="Split class cost" disabled={false} press={() => setOpen(true)} />;
  return <>
    {busy && <Line text="Loading or saving teacher split…" />}
    {message && <Line text={message} />}
    {errorKind === 'load' && <Button
      label="Try again"
      disabled={busy}
      press={() => setLoadVersion(value => value + 1)}
    />}
    {context?.students.length === 0 && <Line text="No joined students are available for this class." />}
    {context && context.students.length > 0 && <>
      <Field label="Class cost description" value={draft.description}
        change={description => setDraft({ ...draft, description })} />
      <Field label={`Class total (${context.currency})`} value={draft.total}
        change={total => setDraft({ ...draft, total })} numeric />
      <Line text="Payer: You" />
      {(['equal', 'fixed'] as const).map(mode => <Button key={mode}
        label={mode === 'equal' ? 'Split equally' : 'Split by amount'}
        disabled={busy || draft.mode === mode} press={() => setDraft({ ...draft, mode })} />)}
      {preview && <Line text={preview} />}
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
            change={value => update({ value })} numeric />}
        </React.Fragment>;
      })}
      {errorKind === 'save' && <Button
        label="Try again"
        disabled={busy}
        press={() => void save()}
      />}
      <Button label="Ask for payment" disabled={busy} press={() => void save()} />
    </>}
    <Button label="Close split" disabled={busy} press={() => {
      setOpen(false);
      setContext(undefined);
      setMessage('');
      setErrorKind(undefined);
    }} />
  </>;
}
