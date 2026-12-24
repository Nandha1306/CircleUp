import React, { useEffect, useState, type ReactNode } from 'react';
import { BackHandler, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import type { Group } from '../auth/api';
import { backAction, subscribeBack } from '../auth/backPolicy';

// Shared navigation slots let Groups, Media and Location owners supply screens
// without replacing the login shell. These defaults contain no protected data.
export type GroupSlot = 'overview' | 'photos' | 'location';
export type GroupSlots = Partial<Record<GroupSlot, (group: Group) => ReactNode>>;

export function GroupScreen({ group, onBack, slots = {} }: { group: Group; onBack: () => void; slots?: GroupSlots }) {
  const [slot, setSlot] = useState<GroupSlot>('overview');
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const action = backAction(slot === 'overview' ? 'group-overview' : 'group-tab');
    const subscription = subscribeBack(listener => BackHandler.addEventListener('hardwareBackPress', listener), action, {
      circles: onBack,
      overview: () => setSlot('overview'),
    });
    return () => subscription?.remove();
  }, [onBack, slot]);
  return <View style={styles.stack}>
    <Pressable onPress={onBack} accessibilityRole="button" style={styles.back}><Text style={styles.link}>‹ All groups</Text></Pressable>
    <Text style={styles.title}>{group.name}</Text>
    <Text style={styles.muted}>{group.memberCount} members · {group.currency} · {group.status}</Text>
    <View style={styles.tabs} accessibilityRole="tablist">
      {(['overview', 'photos', 'location'] as const).map(name => <Pressable key={name} accessibilityRole="tab"
        accessibilityState={{ selected: slot === name }} onPress={() => setSlot(name)}
        style={[styles.tab, slot === name && styles.selected]}>
        <Text style={[styles.tabText, slot === name && styles.selectedText]}>{name === 'location' ? 'Map' : name[0].toUpperCase() + name.slice(1)}</Text>
      </Pressable>)}
    </View>
    {slots[slot] ? slots[slot]!(group) : <View style={styles.card}>
      <Text style={styles.heading}>{slot === 'overview' ? 'A space for your people' : slot === 'photos' ? 'Your shared album' : 'Stay connected'}</Text>
      <Text style={styles.muted}>{slot === 'overview' ? 'Keep your group’s photos and shared moments together.'
        : slot === 'photos' ? 'Your group’s photos will appear here.' : 'Locations shared with your group will appear here.'}</Text>
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  stack: { gap: 18 }, back: { alignSelf: 'flex-start', paddingVertical: 10 }, link: { color: '#181818', fontWeight: '600' },
  title: { color: '#181818', fontSize: 28, fontWeight: '700' }, muted: { color: '#756F66', fontSize: 15, lineHeight: 23 },
  tabs: { flexDirection: 'row', backgroundColor: '#EAE0D2', borderRadius: 16, padding: 4 },
  tab: { flex: 1, paddingVertical: 12, alignItems: 'center', borderRadius: 12 }, selected: { backgroundColor: '#FFFFFF' },
  tabText: { color: '#756F66', fontWeight: '600' }, selectedText: { color: '#181818' },
  card: { backgroundColor: '#FFFFFF', padding: 24, borderRadius: 20, gap: 12, borderWidth: 1, borderColor: '#D8C7AD' },
  heading: { fontSize: 20, fontWeight: '600', color: '#181818' },
});
