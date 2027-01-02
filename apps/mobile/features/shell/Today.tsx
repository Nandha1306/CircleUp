import React, { useEffect, useState } from 'react';
import { ImageBackground, StyleSheet, Text, View } from 'react-native';
import { Park } from '../../Park';
import { geographicMarkersFor } from '../../../../packages/location-ui/geographic';
import type { Snapshot } from '../../../../packages/location-ui/model';
import { useToday } from '../../../../packages/groups-ui/useToday';
import type { MemberSessionAccess } from '../../../../packages/member-ui/session';
import type { FeatureVisibility } from '../../../../packages/groups-ui/feature-availability';
import { moneyLabel } from '../../../../packages/expenses-ui/Expenses';
import { colours, Pill } from './phoneUi';

/** Native Today layout with the same live data and cancellation as the browser. */
export function Today({ groupId, session, availability, origin, open, names = {}, locationPreview }: {
  groupId: string;
  session: MemberSessionAccess;
  availability: FeatureVisibility;
  origin: string;
  names?: Record<string, string>;
  locationPreview?: Snapshot;
  open(tab: 'Events' | 'Polls' | 'Members' | 'Money' | 'Map' | 'Chat'): void;
}) {
  const today = useToday({ groupId, session, availability, eventsOrigin: origin, expensesOrigin: origin, chatOrigin: origin });
  const next = today.upcoming[0];
  const balance = today.balances;
  const net = balance?.balances.find(row => row.userId === session.identity?.userId)?.netMinor ?? '0';
  const money = !balance ? 'Shared expenses' : net === '0' ? 'You’re settled up'
    : `${net.startsWith('-') ? 'You owe' : 'You get back'} ${moneyLabel(balance.currency, net.replace(/^-/, ''))}`;

  return <View style={styles.stack}>
    {today.loading && <Text accessibilityLiveRegion="polite">Loading Today…</Text>}
    {!!today.error && <View style={styles.card}>
      <Text accessibilityRole="alert" style={styles.muted}>{today.error}</Text>
      <Pill label="Try again" press={today.reload} />
    </View>}
    {availability.events && !today.loading && <View style={styles.card}>
      {/* eslint-disable-next-line @typescript-eslint/no-require-imports -- Metro bundles this static image into the native app. */}
      <ImageBackground source={require('../../../../assets/redesign/sunset.png')} style={styles.landscape} imageStyle={styles.art}>
        <Text style={styles.light}>Coming up</Text>
        <Text accessibilityRole="header" style={styles.title}>{next?.details.title ?? 'Make time for your circle'}</Text>
        <Text style={styles.light}>{next ? new Date(next.details.startsAt).toLocaleString() : 'Your next plan starts here.'}</Text>
        {next && <Text style={styles.light}>{next.details.place}</Text>}
        <View style={styles.timeline}>
          {today.upcoming.slice(0, 3).map(event => <View key={event.id} style={styles.time}>
            <Text style={styles.light}>{new Date(event.details.startsAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</Text>
          </View>)}
        </View>
      </ImageBackground>
      <View style={styles.rsvp}>
        {next ? <>
          <Text style={styles.muted}>{next.rsvpCounts.yes} going, {next.rsvpCounts.maybe} maybe</Text>
          <View style={styles.choices}>
            {([['yes', 'Going'], ['maybe', 'Maybe'], ['no', 'Can’t go']] as const).map(([choice, label]) => <View key={choice} style={styles.choice}>
              <Pill label={label} disabled={today.busy} press={() => void today.answer(choice)} />
            </View>)}
          </View>
          {!!today.message && <Text accessibilityLiveRegion="polite" style={styles.muted}>{today.message}</Text>}
        </> : <Pill label="Plan an event" press={() => open('Events')} />}
      </View>
    </View>}
    <View style={styles.choices}>
      {availability.events && <View style={styles.choice}><Pill tone="grey" label="Events" press={() => open('Events')} /></View>}
      <View style={styles.choice}><Pill tone="grey" label="Members" press={() => open('Members')} /></View>
      {availability.events && <View style={styles.choice}><Pill tone="grey" label="Polls" press={() => open('Polls')} /></View>}
    </View>
    {availability.expenses && <View style={styles.card}>
      <Text style={styles.balance}>{money}</Text>
      <Pill label="See who owes whom" press={() => open('Money')} />
    </View>}
    {availability.chat && <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.balance}>Recent chat</Text>
      {!!today.chatError && <Text style={styles.muted}>{today.chatError}</Text>}
      {today.chatLoading && <Text style={styles.muted}>Loading recent chat…</Text>}
      {!today.chatLoading && !today.chatError && !today.recentChat.length && <Text style={styles.muted}>No recent messages to show.</Text>}
      {today.recentChat.map(message => <View key={message.id} style={styles.stack}>
        <Text style={{ color: colours.navy, fontWeight: '600' }}>{message.senderId === session.identity?.userId ? 'You' : names[message.senderId] ?? 'Circle member'}</Text>
        <Text style={styles.muted}>{message.body || (message.photoId ? 'Photo' : '')}</Text>
        <Text style={styles.muted}>{new Date(message.createdAt).toLocaleString()}</Text>
      </View>)}
      <Pill label="Open chat" press={() => open('Chat')} />
    </View>}
    {availability.location && locationPreview && !locationPreview.school && <TodayMap
      snapshot={locationPreview} names={names} open={() => open('Map')}
    />}
    {availability.location && !locationPreview?.school && <Pill tone="grey" label="See who is sharing" press={() => open('Map')} />}
  </View>;
}

/** This card only draws the supplied snapshot and never starts location collection. */
function TodayMap({ snapshot, names, open }: { snapshot: Snapshot; names: Record<string, string>; open(): void }) {
  const [now, setNow] = useState(Date.now());
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const markers = visible ? geographicMarkersFor(snapshot, Math.max(now, Date.now()), names) : [];
  return <View style={styles.card}>
    <Text accessibilityRole="header" style={styles.balance}>Map</Text>
    <Park mode="real" compact foreground={setVisible} markers={markers} />
    <Text style={styles.muted}>{markers.filter(marker => !marker.pin).length} current shared positions</Text>
    <Text style={styles.muted}>OpenFreeMap can see the area viewed. It receives no circle credentials or member markers.</Text>
    <Pill label="Open full map" press={open} />
  </View>;
}

const styles = StyleSheet.create({
  stack: { gap: 14 },
  card: { backgroundColor: '#fff', borderRadius: 20, borderWidth: 1, borderColor: colours.border, overflow: 'hidden', gap: 12, padding: 12 },
  landscape: { minHeight: 320, padding: 18, gap: 10 },
  art: { borderRadius: 14 },
  title: { color: '#fff', fontSize: 26, fontWeight: '700' },
  light: { color: '#fff', fontSize: 13 },
  timeline: { flexDirection: 'row', justifyContent: 'space-between', gap: 8, marginTop: 80 },
  time: { padding: 8, backgroundColor: '#0e1b2d99', borderRadius: 20 },
  rsvp: { gap: 12, padding: 4 },
  muted: { color: colours.muted, fontSize: 13, lineHeight: 20 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  choice: { flex: 1, minWidth: 75 },
  balance: { color: colours.navy, fontSize: 23, fontWeight: '700' },
});
