import { useEffect, useState } from 'react';
import type { MemberSessionAccess } from '../member-ui/session';
import { buildInput, type EventItem } from './api';
import { useEvents } from './useEvents';

export type EventProps = {
  session: MemberSessionAccess;
  groupId: string;
  groupName: string;
  version: number;
  origin: string;
};

export const choices = ['yes', 'no', 'maybe'] as const;
export const labels = { yes: 'Yes', no: 'No', maybe: 'Maybe' };
export const fields = { title: 'Event title', place: 'Place', date: 'Date', time: 'Start time' };
const empty = { title: '', place: '', date: '', time: '' };

export function when(event: EventItem) {
  return new Date(event.details.startsAt).toLocaleString(undefined, {
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });
}

export function counts(event: EventItem) {
  return choices.map(choice => labels[choice] + ' ' + event.rsvpCounts[choice]).join(' · ');
}

// The draft stays on this keyed screen. Switching circle or session discards it.
export function useEventScreen(props: EventProps, makeKey: () => string) {
  const events = useEvents({ ...props, makeKey });
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(empty);
  const [validation, setValidation] = useState('');
  const [confirmingNotify, setConfirmingNotify] = useState(false);
  useEffect(() => setConfirmingNotify(false), [events.detail?.id]);
  function edit(open: boolean) {
    if (events.error) events.back();
    setDraft(empty);
    setValidation('');
    setEditing(open);
  }
  function change(field: keyof typeof empty, value: string) {
    setValidation('');
    setDraft(previous => ({ ...previous, [field]: value }));
  }
  async function submit() {
    if (events.busy) return;
    try {
      const input = buildInput(draft);
      if (await events.create(input)) {
        setDraft(empty);
        setEditing(false);
      }
    } catch (error) {
      setValidation(error instanceof Error ? error.message : 'Check the event details.');
    }
  }
  function requestNotify() {
    if (!events.busy && !events.denied && events.detail) setConfirmingNotify(true);
  }
  function cancelNotify() {
    if (!events.busy) setConfirmingNotify(false);
  }
  function confirmNotify() {
    if (!confirmingNotify || events.busy) return;
    setConfirmingNotify(false);
    void events.notifyEveryone();
  }
  return { ...events, editing, edit, draft, change, submit, validation,
    confirmingNotify, requestNotify, cancelNotify, confirmNotify };
}
