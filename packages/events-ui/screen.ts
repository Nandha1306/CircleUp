import { useEffect, useState } from 'react';
import { memberName, type NamedMember } from '../member-ui/names';
import type { MemberSessionAccess } from '../member-ui/session';
import { buildInput, defaultReminderMinutes, type EventItem, type EventUpdate, type Rsvp } from './api';
import { useEvents } from './useEvents';
import { deviceTimeZone, zonedFields } from './winner';

/** What the web and mobile events screens receive from the group page. */
export type EventProps = {
  session: MemberSessionAccess;
  groupId: string;
  groupName: string;
  /** Used to show who answered; without it names read "Member". */
  members?: NamedMember[];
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

/** The usual reminder choices, plus any other offset the edited event already has. */
export function reminderOptions(saved: number[] = []) {
  const known: number[] = reminderChoices.map(option => option.minutes);
  const extra = [...new Set(saved)].filter(minutes => !known.includes(minutes));

  return [
    ...reminderChoices,
    ...extra.map(minutes => ({ minutes, label: `${minutes} minutes before` })),
  ].sort((a, b) => b.minutes - a.minutes);
}

/** Fill the form from a saved event, showing the time in the event's own zone. */
export function eventDraft({ details }: EventItem) {
  return {
    title: details.title,
    place: details.place,
    ...zonedFields(details.startsAt, details.timeZone),
  };
}

/** Turn the edited form into a request. An untouched date and time keep the exact saved start. */
export function editInput(event: EventItem, draft: typeof empty, reminderMinutes: number[]): EventUpdate {
  const { startsAt, timeZone } = event.details;
  const before = zonedFields(startsAt, timeZone);
  const input = buildInput({ ...draft, reminderMinutes, timeZone });
  const sameTime = draft.date === before.date && draft.time === before.time;

  return { ...input, startsAt: sameTime ? startsAt : input.startsAt, version: event.version };
}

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

/** Who gave each answer, such as "Yes: You, Asha"; answers nobody gave are left out. */
export function answerNames(rsvps: Rsvp[], members: NamedMember[] = [], me?: string) {
  return choices.flatMap(choice => {
    const names = rsvps
      .filter(rsvp => rsvp.choice === choice)
      .map(rsvp => rsvp.userId === me ? 'You' : memberName(members, rsvp.userId));

    return names.length ? [labels[choice] + ': ' + names.join(', ')] : [];
  });
}

// The draft stays on this keyed screen. Switching circle or session discards it.
/** Screen state shared by web and mobile: the events data plus the form for new and edited events. */
export function useEventScreen(props: EventProps, makeKey: () => string) {
  const events = useEvents({ ...props, makeKey });
  const [editing, setEditing] = useState(false);
  // The event as it was when Edit was pressed. A background refresh must not change its version.
  const [target, setTarget] = useState<EventItem>();
  const [draft, setDraft] = useState(empty);
  const [reminderMinutes, setReminderMinutes] = useState<number[]>([...defaultReminderMinutes]);
  const [validation, setValidation] = useState('');
  const [confirmingNotify, setConfirmingNotify] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);

  // A confirmation or message belongs to one event, so opening another event clears it.
  useEffect(() => {
    setConfirmingNotify(false);
    setConfirmingCancel(false);
    setValidation('');
  }, [events.detail?.id]);

  /** Open the new-event form, or close whichever form is open. */
  function edit(open: boolean) {
    // After a refused edit, show the event as it is now instead of the old copy.
    if (events.error && target) events.open(target.id);
    else if (events.error) events.back();

    setTarget(undefined);
    setDraft(empty);
    setReminderMinutes([...defaultReminderMinutes]);
    setValidation('');
    setEditing(open);
  }

  /** Open the same form filled with the open event. */
  function editEvent() {
    const event = events.detail;
    if (!event || !event.canManage || event.cancelledAt || events.busy) return;

    let filled: typeof empty;

    try {
      filled = eventDraft(event);
    } catch {
      // An older phone may not know a time zone that the server accepted.
      setValidation(`This device cannot show the time zone ${event.details.timeZone}. Edit the event on another device.`);
      return;
    }

    setTarget(event);
    setDraft(filled);
    setReminderMinutes([...(event.details.reminderMinutes ?? [])]);
    setValidation('');
    setConfirmingNotify(false);
    setConfirmingCancel(false);
    setEditing(true);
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

  /** Validate the draft and save it; the form closes only if the save worked. */
  async function submit() {
    if (events.busy) return;

    try {
      const saved = target
        ? await events.update(target.id, editInput(target, draft, reminderMinutes))
        : await events.create(buildInput({ ...draft, reminderMinutes }));

      if (saved) {
        setTarget(undefined);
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

  /** Ask for confirmation before calling the event off. */
  function requestCancel() {
    if (!events.busy && events.detail?.canManage) setConfirmingCancel(true);
  }

  /** Close the confirmation and leave the event as it is. */
  function keepEvent() {
    if (!events.busy) setConfirmingCancel(false);
  }

  /** Cancel the event after the confirmation. */
  function confirmCancel() {
    if (!confirmingCancel || events.busy) return;
    setConfirmingCancel(false);
    setEditing(false);
    setTarget(undefined);
    events.cancelEvent();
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
    answers: answerNames(events.rsvps, props.members, props.session.identity?.userId),
    editing,
    edit,
    editEvent,
    editingSaved: Boolean(target),
    formTimeZone: target?.details.timeZone ?? deviceTimeZone(),
    reminderOptions: reminderOptions(target?.details.reminderMinutes),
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
    confirmingCancel,
    requestCancel,
    keepEvent,
    confirmCancel,
  };
}
