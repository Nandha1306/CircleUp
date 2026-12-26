import { useEffect, useState } from 'react';
import type { MemberSessionAccess } from '../member-ui/session';
import { buildInput, defaultReminderMinutes, type EventItem } from './api';
import { useEvents } from './useEvents';

/** What the web and mobile events screens receive from the group page. */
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
export const reminderChoices = [
  { minutes: 60, label: '1 hour before' },
  { minutes: 15, label: '15 minutes before' },
  { minutes: 1, label: '1 minute before' },
  { minutes: 0, label: 'At start' },
] as const;
const empty = { title: '', place: '', date: '', time: '' };

/** Toggle an offset; removing the final choice deliberately leaves no reminders. */
export function toggleReminderSelection(selected: number[], minutes: number): number[] {
  return selected.includes(minutes)
    ? selected.filter(value => value !== minutes)
    : [...selected, minutes].sort((a, b) => b - a);
}

/** The event start in the viewer's own language and time zone. */
export function when(event: EventItem) {
  return new Date(event.details.startsAt).toLocaleString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  });
}

/** One-line summary of the RSVP counts, such as "Yes 2 · No 0 · Maybe 1". */
export function counts(event: EventItem) {
  return choices.map(choice => labels[choice] + ' ' + event.rsvpCounts[choice]).join(' · ');
}

// The draft stays on this keyed screen. Switching circle or session discards it.
/** Screen state shared by web and mobile: the events data plus the new-event form. */
export function useEventScreen(props: EventProps, makeKey: () => string) {
  const events = useEvents({ ...props, makeKey });
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(empty);
  const [reminderMinutes, setReminderMinutes] = useState<number[]>([...defaultReminderMinutes]);
  const [validation, setValidation] = useState('');
  const [confirmingNotify, setConfirmingNotify] = useState(false);

  // A confirmation belongs to one event, so opening another event cancels it.
  useEffect(() => setConfirmingNotify(false), [events.detail?.id]);

  /** Open or close the new-event form with an empty draft. */
  function edit(open: boolean) {
    if (events.error) events.back();
    setDraft(empty);
    setReminderMinutes([...defaultReminderMinutes]);
    setValidation('');
    setEditing(open);
  }

  /** Update one form field and clear the old validation message. */
  function change(field: keyof typeof empty, value: string) {
    setValidation('');
    setDraft(previous => ({ ...previous, [field]: value }));
  }

  /** Toggle one supported reminder offset while keeping the draft's other choices. */
  function toggleReminder(minutes: number) {
    setReminderMinutes(previous => toggleReminderSelection(previous, minutes));
  }

  /** Validate the draft and create the event; the form closes only if the save worked. */
  async function submit() {
    if (events.busy) return;

    try {
      const input = buildInput({ ...draft, reminderMinutes });

      if (await events.create(input)) {
        setDraft(empty);
        setReminderMinutes([...defaultReminderMinutes]);
        setEditing(false);
      }
    } catch (error) {
      setValidation(error instanceof Error ? error.message : 'Check the event details.');
    }
  }

  /** Ask for confirmation before notifying the circle. */
  function requestNotify() {
    if (!events.busy && !events.denied && events.detail) setConfirmingNotify(true);
  }

  /** Close the confirmation without sending anything. */
  function cancelNotify() {
    if (!events.busy) setConfirmingNotify(false);
  }

  /** Send the confirmed notification. */
  function confirmNotify() {
    if (!confirmingNotify || events.busy) return;
    setConfirmingNotify(false);
    void events.notifyEveryone();
  }

  return {
    ...events,
    editing,
    edit,
    draft,
    reminderMinutes,
    toggleReminder,
    change,
    submit,
    validation,
    confirmingNotify,
    requestNotify,
    cancelNotify,
    confirmNotify,
  };
}
