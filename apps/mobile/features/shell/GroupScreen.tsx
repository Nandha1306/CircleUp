import React, { useEffect, useState, type ReactNode } from 'react';
import { BackHandler, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { memberCount } from '../../../../packages/groups-ui/member-count';
import type { Group } from '../auth/api';
import { backAction, subscribeBack } from '../auth/backPolicy';

// Shared navigation slots let Groups, Media and Location owners supply screens
// without replacing the login shell. These defaults contain no protected data.
export type GroupSlot = 'overview' | 'photos' | 'location' | 'chat' | 'events' | 'polls';
export type GroupPollTarget = { groupId: string; pollId?: string; requestId: number };
export type GroupSlots = Partial<Record<GroupSlot, (group: Group, openPoll?: GroupPollTarget) => ReactNode>>;

/** One circle's screen with tabs for overview, photos, map, chat, events and polls. */
export function GroupScreen({
  group,
  onBack,
  slots = {},
  openPoll,
}: {
  group: Group;
  onBack: () => void;
  slots?: GroupSlots;
  openPoll?: GroupPollTarget;
}) {
  const [slot, setSlot] = useState<GroupSlot>(() =>
    openPoll?.groupId !== group.id ? 'overview' : openPoll.pollId ? 'polls' : 'chat',
  );

  useEffect(() => {
    if (openPoll?.groupId === group.id) setSlot(openPoll.pollId ? 'polls' : 'chat');
  }, [group.id, openPoll?.groupId, openPoll?.requestId]);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const action = backAction(slot === 'overview' ? 'group-overview' : 'group-tab');

    const subscription = subscribeBack(
      listener => BackHandler.addEventListener('hardwareBackPress', listener),
      action,
      {
        circles: onBack,
        overview: () => setSlot('overview'),
      },
    );

    return () => subscription?.remove();
  }, [onBack, slot]);

  const tabs: GroupSlot[] = ['overview', 'photos', 'location'];

  if (slots.chat && group.status === 'active') tabs.push('chat');
  if (slots.events && group.status === 'active') tabs.push('events');
  if (slots.polls && (group.status === 'active' || openPoll?.groupId === group.id)) tabs.push('polls');
  const visible = tabs.includes(slot) ? slot : 'overview';

  return <View style={styles.stack}>
    <Pressable onPress={onBack} accessibilityRole="button" style={styles.back}>
      <Text style={styles.link}>‹ All groups</Text>
    </Pressable>
    <Text style={styles.title}>{group.name}</Text>
    <Text style={styles.muted}>
      {memberCount(group.memberCount)} · {group.currency} · {group.status}
    </Text>
    <View style={styles.tabs} accessibilityRole="tablist">
      {tabs.map(name => <Pressable
        key={name}
        accessibilityRole="tab"
        accessibilityState={{ selected: visible === name }}
        onPress={() => setSlot(name)}
        style={[styles.tab, visible === name && styles.selected]}
      >
        <Text style={[styles.tabText, visible === name && styles.selectedText]}>
          {name === 'location' ? 'Map' : name[0].toUpperCase() + name.slice(1)}
        </Text>
      </Pressable>)}
    </View>
    {slots[visible] ? slots[visible]!(group, visible === 'polls' ? openPoll : undefined) : <View style={styles.card}>
      <Text style={styles.heading}>
        {visible === 'overview'
          ? 'A space for your people'
          : visible === 'photos'
            ? 'Your shared album'
            : 'Stay connected'}
      </Text>
      <Text style={styles.muted}>
        {visible === 'overview'
          ? 'Keep your group’s photos and shared moments together.'
          : visible === 'photos'
            ? 'Your group’s photos will appear here.'
            : 'Locations shared with your group will appear here.'}
      </Text>
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  stack: { gap: 18 },
  back: { alignSelf: 'flex-start', paddingVertical: 10 },
  link: { color: '#17192f', fontWeight: '600' },
  title: { color: '#17192f', fontSize: 28, fontWeight: '700' },
  muted: { color: '#5a5e72', fontSize: 15, lineHeight: 23 },
  tabs: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    backgroundColor: '#f2f3f7',
    borderRadius: 16,
    padding: 4,
  },
  tab: { flexGrow: 1, minWidth: 68, paddingVertical: 12, alignItems: 'center', borderRadius: 12 },
  selected: { backgroundColor: '#FFFFFF' },
  tabText: { color: '#5a5e72', fontWeight: '600' },
  selectedText: { color: '#17192f' },
  card: {
    backgroundColor: '#FFFFFF',
    padding: 24,
    borderRadius: 20,
    gap: 12,
    borderWidth: 1,
    borderColor: '#ffcc2f',
  },
  heading: { fontSize: 20, fontWeight: '600', color: '#17192f' },
});
