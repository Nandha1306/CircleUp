import React, { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { BackHandler, Pressable, StyleSheet, Text, View } from 'react-native';
import type { CircleParts } from '../../../../packages/groups-ui/Groups';
import { allFeaturesAvailable, type CircleFeature } from '../../../../packages/groups-ui/feature-availability';
import { memberCount, memberWord } from '../../../../packages/groups-ui/member-count';
import { ChatOnScreen } from '../../../../packages/chat-ui/visibility';
import { MapVisibility } from '../../../../packages/location-ui/MapVisibility';
import { AnsweringCall } from '../calls/answering';
import { Today } from './Today';
import { Bubbles, colours, Pill, PhoneShell, Ring, Sheet, StateView } from './phoneUi';

type Tab = 'Circle' | 'Chat' | 'Map' | 'Money' | 'Photos' | 'Polls' | 'Events' | 'Members' | 'Call';
const barTabs = ['Circle', 'Map', 'Money', 'Photos', 'Chat'] as const;
type Active = NonNullable<CircleParts['active']>;
const tabFeature: Partial<Record<Tab, CircleFeature>> = {
  Chat: 'chat', Map: 'location', Money: 'expenses', Photos: 'media', Polls: 'events', Events: 'events', Call: 'calls',
};

/** The phone-only screens and account tools the shared circle pieces do not know about. */
export const PhoneCircle = createContext<{
  photos?(group: Active): ReactNode;
  location?(group: Active): ReactNode;
  footer?: ReactNode;
  origin?: string;
}>({});

/** The phone circle screen: bubbles home, new group, and one circle with a bottom tab bar. */
export function PhoneCircleLayout(parts: CircleParts) {
  const { groups, active, people, busy, open } = parts;
  const availability = parts.availability ?? allFeaturesAvailable;
  const { photos, location, footer, origin = '' } = useContext(PhoneCircle);
  const { setBar, creating } = useContext(PhoneShell);
  const { call } = useContext(AnsweringCall);
  const [tab, setTab] = useState<Tab>('Circle');
  const [adding, setAdding] = useState(creating);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [memberSheet, setMemberSheet] = useState<'invite' | 'settings' | 'requests' | undefined>();
  const [mapOpened, setMapOpened] = useState(false);
  const [photosOpened, setPhotosOpened] = useState(false);
  const shownTabs = barTabs.filter(name => !tabFeature[name] || availability[tabFeature[name]!]);
  const showNew = adding;
  const inCircle = Boolean(active) && !showNew;
  const ready = active?.status === 'active';

  useEffect(() => {
    setTab('Circle');
    setMapOpened(false);
    setPhotosOpened(false);
    setMemberSheet(undefined);
    // A circle just created or joined leaves the New circle form.
    if (active?.id) setAdding(false);
  }, [active?.id]);

  // An answered call opens on its own tab. Declared after the reset so it wins.
  useEffect(() => {
    if (call && call.groupId === active?.id && availability.calls) setTab('Call');
  }, [call, active?.id, availability.calls]);

  useEffect(() => {
    const feature = tabFeature[tab];
    if (feature && !availability[feature]) setTab('Circle');
  }, [availability, tab]);

  useEffect(() => {
    if (tab === 'Map') setMapOpened(true);
    if (tab === 'Photos') setPhotosOpened(true);
    if (tab === 'Circle' || !inCircle) return;

    // Android Back returns to the circle before it leaves the circle.
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      setTab('Circle');
      return true;
    });

    return () => listener.remove();
  }, [tab, inCircle]);

  useEffect(() => {
    setBar(inCircle ? <View style={styles.bar} accessibilityRole="tablist">
      {shownTabs.map(name => <Pressable
        key={name}
        accessibilityRole="tab"
        accessibilityState={{ selected: tab === name }}
        onPress={() => setTab(name)}
        style={[styles.barTab, tab === name && styles.barSelected]}
      >
        <Text style={[styles.barText, tab === name && styles.barSelectedText]}>{name === 'Circle' ? 'Today' : name}</Text>
      </Pressable>)}
    </View> : undefined);

    return () => setBar(undefined);
  }, [tab, inCircle, setBar, availability]);

  /** Keep a panel mounted while hidden, so a call or live share survives a change of tab. */
  const panel = (name: Tab, content: ReactNode) => (
    <View style={[
      styles.panel,
      (showNew || (
        tab !== name && !(name === 'Call' && parts.callActive && !availability.calls)
      )) && styles.hidden,
    ]}>
      {content}
    </View>
  );

  return <View style={styles.stack}>
    {parts.status}
    {parts.invitations}
    {showNew && <>
      <Text accessibilityRole="header" style={styles.title}>New circle</Text>
      {parts.create}
      {parts.roster && <>
        <Pill tone="grey" label={rosterOpen ? 'Hide email roster' : 'Invite people from an email roster'} press={() => setRosterOpen(value => !value)} />
        {rosterOpen && parts.roster}
      </>}
      {parts.join && <>
        <Text accessibilityRole="header" style={styles.heading}>Join with a link</Text>
        {parts.join}
      </>}
      <Pill tone="grey" label="Cancel" press={() => setAdding(false)} />
    </>}
    {!showNew && !active && <>
      <Text accessibilityRole="header" style={styles.title}>Your circles</Text>
      {parts.loadError ? <>
        <Text accessibilityRole="alert" style={styles.note}>Could not load your circles: {parts.loadError}</Text>
        <Pill label="Try again" disabled={busy} press={parts.retry} />
      </> : parts.loaded ? groups.length ? <Bubbles groups={groups} disabled={busy} open={open} />
        : <StateView state="empty" title="You are not in a circle yet" text="Create a circle or join using an invitation." /> : <Text accessibilityRole="status" style={styles.note}>Loading your circles…</Text>}
      <Pill label="New circle" press={() => setAdding(true)} />
      {parts.join && <>
        <Text accessibilityRole="header" style={styles.heading}>Join with a link</Text>
        {parts.join}
      </>}
      {footer}
    </>}
    {active && <>
      {!showNew && <View style={styles.head}>
        <Text accessibilityRole="header" style={styles.title}>{active.name}</Text>
        {ready && availability.calls && <Pill label="Call" press={() => setTab('Call')} />}
      </View>}
      {!showNew && !ready && <Text style={styles.note}>
        This circle needs more members before the map, money, chat, events and calls open. Invite people under Members.
      </Text>}
      {panel('Circle', <>
        {ready && parts.session && !showNew && tab === 'Circle' ? <Today
          key={active.id}
          groupId={active.id}
          session={parts.session}
          availability={availability}
          locationPreview={parts.locationPreview}
          origin={origin}
          names={Object.fromEntries(people.map(person => [person.userId, person.name]))}
          open={setTab}
        /> : <>
          <Ring people={people} title={active.name} note={memberCount(active.memberCount)} />
          <Pill tone="grey" label="Members" press={() => setTab('Members')} />
        </>}
      </>)}
      {panel('Chat', <ChatOnScreen.Provider value={tab === 'Chat' && !showNew}>{parts.chat}</ChatOnScreen.Provider>)}
      {panel('Map', <>
        {mapOpened && location?.(active)}
        <MapVisibility.Provider value={tab === 'Map' && !showNew}>
          {parts.map}
        </MapVisibility.Provider>
      </>)}
      {panel('Money', parts.money)}
      {/* Loads on the first visit, then stays mounted so an upload survives a change of tab. */}
      {panel('Photos', photosOpened && photos?.(active))}
      {panel('Polls', parts.polls)}
      {panel('Events', parts.events)}
      {panel('Members', <>
        {memberSheet === 'settings' || memberSheet === 'requests' ? <View style={styles.panel}>
          <Pill tone="grey" label="Back to members" press={() => setMemberSheet(undefined)} />
          <Text accessibilityRole="header" style={styles.heading}>{memberSheet === 'settings' ? 'Circle settings' : 'Join requests'}</Text>
          {memberSheet === 'settings' ? parts.ownerSettings : parts.joinRequests}
          {parts.membershipConfirmation && <Sheet title="Confirm membership action" onClose={() => parts.dismissMembershipConfirmation?.()}>{parts.membershipConfirmation}</Sheet>}
        </View> : parts.memberEntries === undefined ? <>
          <Ring people={people} title={`${active.memberCount}`} note={memberWord(active.memberCount)} />{parts.members}
        </> : <>
          <Text accessibilityRole="header" style={styles.heading}>Members · {memberWord(active.memberCount)}</Text>
          <View style={styles.memberList}>{parts.memberEntries.map(person => <View key={person.userId} style={styles.memberRow}>
            <View style={styles.memberIdentity}>
              <Text style={styles.rowText}>{person.self ? 'You' : person.name}</Text>
              <Text style={styles.memberRole}>{person.role}</Text>
              {person.sharing && <Text style={styles.memberRole}>Sharing location</Text>}
            </View>
            <View style={styles.memberEntryControls}>{person.controls}</View>
          </View>)}</View>
          {parts.memberTools}
          <View style={styles.memberActions}>
            {parts.ownerSettings && <Pill tone="grey" label="Settings" press={() => setMemberSheet('settings')} />}
            {parts.joinRequests && <Pill tone="grey" label="Join requests" press={() => setMemberSheet('requests')} />}
            {parts.membershipActions}
            {parts.inviteControls && <Pill label="Invite" press={() => setMemberSheet('invite')} />}
          </View>
          {parts.membershipConfirmation && <Sheet title="Confirm membership action" onClose={() => parts.dismissMembershipConfirmation?.()}>
            {parts.membershipConfirmation}
          </Sheet>}
          {memberSheet === 'invite' && <Sheet title="Invite people" onClose={() => setMemberSheet(undefined)}>
            {parts.inviteControls}
            <Pill tone="grey" label="Close" press={() => setMemberSheet(undefined)} />
          </Sheet>}
        </>}
      </>)}
      {panel('Call', parts.calls)}
    </>}
  </View>;
}

const styles = StyleSheet.create({
  stack: { gap: 14 },
  panel: { gap: 12 },
  hidden: { display: 'none' },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  title: { flexShrink: 1, color: colours.navy, fontSize: 26, fontWeight: '700' },
  heading: { color: colours.navy, fontSize: 18, fontWeight: '700' },
  note: { color: colours.muted, lineHeight: 21 },
  row: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12,
    minHeight: 56, borderTopWidth: 1, borderColor: colours.border,
  },
  rowText: { flexShrink: 1, color: colours.navy, fontSize: 15, fontWeight: '600' },
  memberList: { gap: 4 },
  memberRow: { minHeight: 48, borderBottomWidth: 1, borderColor: colours.border, gap: 8, paddingVertical: 8 },
  memberIdentity: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  memberEntryControls: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  memberRole: { color: colours.muted, fontSize: 13 },
  memberActions: { gap: 8 },
  link: { color: colours.link, fontWeight: '700' },
  bar: {
    flexDirection: 'row', gap: 2, padding: 4, backgroundColor: '#ffffff',
    borderTopWidth: 1, borderColor: colours.border,
  },
  barTab: { flex: 1, minHeight: 48, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  barSelected: { backgroundColor: colours.grey },
  barText: { color: colours.muted, fontSize: 12, fontWeight: '600' },
  barSelectedText: { color: colours.navy },
});
