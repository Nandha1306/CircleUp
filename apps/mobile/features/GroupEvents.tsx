import React, { useContext } from 'react';
import * as Location from 'expo-location';
import { ImageBackground, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  choices,
  counts,
  fields,
  labels,
  useEventScreen,
  when,
  type EventProps,
} from '../../../packages/events-ui/screen';
import { placeLabel, placeText, usePlaces } from '../../../packages/events-ui/usePlaces';
import { memberControls } from '../MemberControls';
import { AnsweringCall } from './calls/answering';
import { Sheet } from './shell/phoneUi';
import sunsetArtwork from '../../../assets/redesign/sunset.png';

const { Button, Line } = memberControls;
// This is a request identifier, scoped to the signed-in organizer by Events.
const makeKey = () => 'events-' + Date.now() + '-' + Math.random().toString(36).slice(2);
const captions = { ...fields, date: 'Date (YYYY-MM-DD)', time: 'Start time (HH:MM, 24-hour)' };

/** Read the phone's position once, asking for permission if needed. */
async function locate() {
  if (!(await Location.requestForegroundPermissionsAsync()).granted) throw new Error('Denied');

  return (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced })).coords;
}

/** Recommended places under the Place field; choosing one fills the field. */
function PlacePicker({ session, origin, disabled, choose }: Pick<EventProps, 'session' | 'origin'> & {
  disabled: boolean;
  choose(text: string): void;
}) {
  const { places, message, busy, load } = usePlaces({ origin, session, locate });

  return <>
    <Button label="Recommended places" disabled={disabled || busy} press={() => void load(false)} />
    <Button label="Places near me" disabled={disabled || busy} press={() => void load(true)} />
    {busy ? <Line text="Loading places…" /> : message !== '' ? <Line text={message} /> : null}
    {places?.map(place => <Button
      key={place.id}
      label={placeLabel(place)}
      disabled={disabled}
      press={() => choose(placeText(place))}
    />)}
  </>;
}

/** Mobile events screen of one circle: list, detail with RSVP, and the form for new and edited events. */
export function GroupEvents(props: EventProps) {
  const ui = useEventScreen(props, makeKey);
  const calls = useContext(AnsweringCall);
  const { busy, detail, denied, editing } = ui;
  const problem = ui.validation || ui.error || (denied ? 'You no longer have access to these events.' : '');
  const alert = problem ? <>
    <Text accessibilityRole="alert" style={styles.error}>{problem}</Text>
    {!denied && !editing && ui.canRetry && !!ui.error &&
      <Button label="Try again" disabled={busy} press={ui.retry} />}
  </> : null;
  // The buttons of a form or an event are low on the screen. A message at the top would be out of sight.
  const alertInPlace = !denied && (editing || !!detail);

  return <View style={styles.panel}>
    <Text style={styles.circle}>{props.groupName}</Text>
    {detail ? <ImageBackground
      source={sunsetArtwork}
      style={styles.detailHero}
      imageStyle={styles.detailHeroImage}
    >
      {detail.cancelledAt && <Text style={styles.cancelled}>Cancelled</Text>}
      <Text accessibilityRole="header" style={styles.detailHeroTitle}>{detail.details.title}</Text>
      <Text style={styles.detailHeroTime}>{when(detail)}</Text>
    </ImageBackground> : <Text accessibilityRole="header" style={styles.heading}>
      {denied ? 'Events unavailable' : editing ? ui.editingSaved ? 'Edit event' : 'New event' : 'Events'}
    </Text>}
    {!alertInPlace && alert}
    {ui.starting === 'notify'
      ? <Line text="Sending notification…" />
      : ui.starting === 'audio' || ui.starting === 'video'
        ? <Line text={'Starting ' + ui.starting + ' call…'} />
      : busy
        ? <Line text="Updating events…" />
        : !denied && !editing && ui.notice ? <Line text={ui.notice} /> : null}
    {!denied &&
      (editing ? <>
        <View style={styles.formRow}>
        {(['title', 'place', 'date', 'time'] as const).map(key => <View
          key={key}
          style={key === 'date' || key === 'time' ? styles.half : styles.full}
        >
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
        </View>
        <PlacePicker
          session={props.session}
          origin={props.origin}
          disabled={busy}
          choose={text => ui.change('place', text)}
        />
        <Text style={styles.label}>Reminders</Text>
        {ui.reminderOptions.map(option => <Button
          key={option.minutes}
          label={`${ui.reminderMinutes.includes(option.minutes) ? 'Selected' : 'Select'} ${option.label}`}
          disabled={busy}
          press={() => ui.toggleReminder(option.minutes)}
        />)}
        <Text>{ui.editingSaved ? 'Event time zone' : 'Local time'} · {ui.formTimeZone}</Text>
        {alert}
        <Button
          disabled={busy}
          label={ui.editingSaved ? 'Save changes' : 'Create event'}
          press={() => void ui.submit()}
        />
        {ui.editingSaved && <Button label="Cancel this event" disabled={busy} press={ui.requestCancel} />}
        <Button disabled={busy} label="Cancel" press={() => ui.edit(false)} />
      </> : detail ? <>
        <Text>{when(detail)}</Text>
        <Text>{detail.details.place}</Text>
        {!detail.cancelledAt && <Text style={styles.label}>Can you make it?</Text>}
        <Line text={counts(detail)} />
        {ui.answers.map(line => <Text key={line}>{line}</Text>)}
        {!detail.cancelledAt && choices.map(choice => <Button
          key={choice}
          label={'RSVP ' + labels[choice]}
          disabled={busy}
          press={() => ui.answer(choice)}
        />)}
        {calls.joinStarted && !detail.cancelledAt && <View>
          <Text style={styles.label}>Start call</Text>
          {(['audio', 'video'] as const).map(mode => <Button key={mode}
            label={'Start ' + mode + ' call'}
            disabled={busy || Boolean(calls.inCall) || Boolean(calls.call)}
            press={() => ui.startCall(mode, id => calls.joinStarted!(props.groupId, id))} />)}
          <Text>{calls.inCall ? 'Use the Call tab to manage your call.' : 'Rings the members of this circle.'}</Text>
        </View>}
        {alert}
        {detail.cancelledAt ? null : !ui.confirmingNotify
          ? <Button label="Notify everyone" disabled={busy} press={ui.requestNotify} />
          : <Sheet title="Confirm notification" onClose={ui.cancelNotify}>
            <Text accessibilityRole="header" style={styles.label}>Confirm notification</Text>
            <Text>Send an inbox notification to other eligible members of this circle? You won’t receive a copy.</Text>
            <Button label="Send notification" disabled={busy} press={() => void ui.confirmNotify()} />
            <Button label="Cancel notification" disabled={busy} press={ui.cancelNotify} />
          </Sheet>}
        {detail.canManage && !detail.cancelledAt && !ui.confirmingCancel && <>
            <Button label="Edit event" disabled={busy} press={ui.editEvent} />
            <Button label="Cancel event" disabled={busy} press={ui.requestCancel} />
        </>}
        <Button label="Back to events" disabled={busy} press={ui.back} />
      </> : <>
        <View style={styles.formRow} accessibilityRole="group" accessibilityLabel="Event period">
          <Button label="Upcoming" disabled={busy} press={() => ui.changePeriod('upcoming')} />
          <Button label="Past" disabled={busy} press={() => ui.changePeriod('past')} />
        </View>
        <Line text={`Showing ${ui.period} events.`} />
        <Button label="New event" disabled={busy} press={() => ui.edit(true)} />
        <Button label="Refresh events" disabled={busy} press={ui.refresh} />
        {!busy && !ui.error && !ui.items.length && <Line text="No events yet" />}
        {ui.items.map(event => <View key={event.id} style={styles.row}>
          <Text style={styles.label}>{event.details.title}</Text>
          {event.cancelledAt ? <Text style={styles.cancelled}>Cancelled</Text> : null}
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
    {ui.confirmingCancel && <Sheet title="Cancel this event?" onClose={ui.keepEvent}>
      <Text accessibilityRole="header" style={styles.label}>Cancel this event?</Text>
      <Text>It stays in the list marked as cancelled, and other members are told. This cannot be undone.</Text>
      <Button label="Yes, cancel event" disabled={busy} press={ui.confirmCancel} />
      <Button label="Keep event" disabled={busy} press={ui.keepEvent} />
    </Sheet>}
  </View>;
}

const styles = StyleSheet.create({
  panel: { padding: 16, borderRadius: 18, backgroundColor: '#ffffff', gap: 12 },
  circle: { color: '#2348d6', fontWeight: '600' },
  heading: { color: '#0e1b2d', fontSize: 24, fontWeight: '700' },
  detailHero: { minHeight: 220, padding: 20, justifyContent: 'flex-end', borderRadius: 16, overflow: 'hidden', gap: 6 },
  detailHeroImage: { borderRadius: 16 },
  detailHeroTitle: { color: '#ffffff', fontSize: 26, fontWeight: '700' },
  detailHeroTime: { color: '#ffffff', fontSize: 15, fontWeight: '600' },
  label: { color: '#0e1b2d', fontSize: 16, fontWeight: '600' },
  row: { borderTopWidth: 1, borderColor: '#e5e8ef', paddingTop: 12, gap: 8 },
  error: { color: '#8d2922' },
  cancelled: { color: '#8d2922', fontWeight: '700' },
  confirmation: { padding: 12, borderWidth: 1, borderColor: '#a6afbf', borderRadius: 12, gap: 8 },
  formRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  full: { width: '100%' },
  half: { flexGrow: 1, flexBasis: '45%' },
  input: {
    minHeight: 48,
    padding: 12,
    borderWidth: 1,
    borderColor: '#a6afbf',
    color: '#0e1b2d',
    borderRadius: 14,
  },
});
