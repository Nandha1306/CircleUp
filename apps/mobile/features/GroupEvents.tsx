import React from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import {
  choices,
  counts,
  fields,
  labels,
  reminderChoices,
  useEventScreen,
  when,
  type EventProps,
} from '../../../packages/events-ui/screen';
import { memberControls } from '../MemberControls';

const { Button, Line } = memberControls;
// This is a request identifier, scoped to the signed-in organizer by Events.
const makeKey = () => 'events-' + Date.now() + '-' + Math.random().toString(36).slice(2);
const captions = { ...fields, date: 'Date (YYYY-MM-DD)', time: 'Start time (HH:MM, 24-hour)' };

/** Mobile events screen of one circle: list, detail with RSVP, and the new-event form. */
export function GroupEvents(props: EventProps) {
  const ui = useEventScreen(props, makeKey);
  const { busy, detail, denied, editing } = ui;

  return <View style={styles.panel}>
    <Text style={styles.circle}>{props.groupName}</Text>
    <Text accessibilityRole="header" style={styles.heading}>
      {denied ? 'Events unavailable' : editing ? 'New event' : detail?.details.title ?? 'Events'}
    </Text>
    {(ui.validation || ui.error || denied) ? <Text accessibilityRole="alert" style={styles.error}>
      {ui.validation || ui.error || 'You no longer have access to these events.'}
    </Text> : null}
    {!denied && !editing && ui.canRetry && !!ui.error &&
      <Button label="Try again" disabled={busy} press={ui.retry} />}
    {ui.starting === 'notify'
      ? <Line text="Sending notification…" />
      : busy
        ? <Line text="Updating events…" />
        : !denied && !editing && ui.notice ? <Line text={ui.notice} /> : null}
    {!denied &&
      (editing ? <>
        {(['title', 'place', 'date', 'time'] as const).map(key => <View key={key}>
          <Text style={styles.label}>{captions[key]}</Text>
          <TextInput
            accessibilityLabel={captions[key]}
            style={styles.input}
            value={ui.draft[key]}
            editable={!busy}
            onChangeText={value => ui.change(key, value)}
            maxLength={{ title: 120, place: 200, date: 10, time: 5 }[key]}
            placeholder={
              { title: 'Sunday picnic', place: 'Riverside park', date: '2027-01-16', time: '12:30' }[
                key
              ]
            }
          />
        </View>)}
        <Text style={styles.label}>Reminders</Text>
        {reminderChoices.map(option => <Button
          key={option.minutes}
          label={`${ui.reminderMinutes.includes(option.minutes) ? 'Selected' : 'Select'} ${option.label}`}
          disabled={busy}
          press={() => ui.toggleReminder(option.minutes)}
        />)}
        <Text>Local time · {Intl.DateTimeFormat().resolvedOptions().timeZone}</Text>
        <Button disabled={busy} label="Create event" press={() => void ui.submit()} />
        <Button disabled={busy} label="Cancel" press={() => ui.edit(false)} />
      </> : detail ? <>
        <Text>{when(detail)}</Text>
        <Text>{detail.details.place}</Text>
        <Text style={styles.label}>Can you make it?</Text>
        <Line text={counts(detail)} />
        {choices.map(choice => <Button
          key={choice}
          label={'RSVP ' + labels[choice]}
          disabled={busy}
          press={() => ui.answer(choice)}
        />)}
        {!ui.confirmingNotify
          ? <Button label="Notify everyone" disabled={busy} press={ui.requestNotify} />
          : <View
            accessibilityRole="alert"
            accessibilityLabel="Confirm notification"
            style={styles.confirmation}
          >
            <Text accessibilityRole="header" style={styles.label}>Confirm notification</Text>
            <Text>Send an inbox notification to other eligible members of this circle? You won’t receive a copy.</Text>
            <Button label="Send notification" disabled={busy} press={() => void ui.confirmNotify()} />
            <Button label="Cancel notification" disabled={busy} press={ui.cancelNotify} />
          </View>}
        <Button label="Back to events" disabled={busy} press={ui.back} />
      </> : <>
        <Button label="New event" disabled={busy} press={() => ui.edit(true)} />
        <Button label="Refresh events" disabled={busy} press={ui.refresh} />
        {!busy && !ui.error && !ui.items.length && <Line text="No events yet" />}
        {ui.items.map(event => <View key={event.id} style={styles.row}>
          <Text style={styles.label}>{event.details.title}</Text>
          <Text>{when(event)}</Text>
          <Text>{event.details.place}</Text>
          <Text>{counts(event)}</Text>
          <Button
            label={'View ' + event.details.title}
            disabled={busy}
            press={() => ui.open(event.id)}
          />
        </View>)}
        {ui.hasMore && <Button label="Load more events" disabled={busy} press={ui.more} />}
      </>)}
  </View>;
}

const styles = StyleSheet.create({
  panel: { padding: 16, borderRadius: 18, backgroundColor: '#fffaf2', gap: 12 },
  circle: { color: '#38533f', fontWeight: '600' },
  heading: { color: '#181818', fontSize: 24, fontWeight: '700' },
  label: { color: '#181818', fontSize: 16, fontWeight: '600' },
  row: { borderTopWidth: 1, borderColor: '#ded1bf', paddingTop: 12, gap: 8 },
  error: { color: '#8d2922' },
  confirmation: { padding: 12, borderWidth: 1, borderColor: '#b3a38b', borderRadius: 12, gap: 8 },
  input: {
    minHeight: 48,
    padding: 12,
    borderWidth: 1,
    borderColor: '#b3a38b',
    color: '#181818',
    borderRadius: 10,
  },
});
