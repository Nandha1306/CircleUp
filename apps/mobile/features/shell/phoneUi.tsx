import React, { createContext, type ReactNode } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

export const colours = {
  navy: '#17192f', yellow: '#ffcc2f', grey: '#f2f3f7', muted: '#5a5e72',
  border: '#e2e3ea', inputBorder: '#8b8fa3', link: '#2348d6', red: '#c62f26',
};
const bubbleColours = ['#ffcc2f', '#a9ccf8', '#a9e3c6', '#f4c0d8', '#d8c8f8', '#ffb4a0'];
const bubbleSizes = [230, 165, 140, 120];

/** What the signed-in shell offers the circle screens: a fixed bottom bar and the "New group" intent. */
export const PhoneShell = createContext<{ setBar(bar: ReactNode): void; creating: boolean }>({
  setBar: () => {},
  creating: false,
});

/** Draw the circles as bubbles, biggest first. */
export function Bubbles({ groups, disabled, open }: {
  groups: { id: string; name: string; memberCount: number }[];
  disabled: boolean;
  open(groupId: string): void;
}) {
  return <View style={styles.bubbles}>
    {groups.map((group, index) => {
      const size = bubbleSizes[Math.min(index, bubbleSizes.length - 1)];

      return <Pressable
        key={group.id}
        accessibilityRole="button"
        accessibilityLabel={`Open ${group.name}`}
        disabled={disabled}
        onPress={() => open(group.id)}
        style={[styles.bubble, {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: bubbleColours[index % bubbleColours.length],
        }]}
      >
        <Text numberOfLines={3} style={[styles.bubbleName, index === 0 && styles.bubbleBig]}>{group.name}</Text>
        <Text style={styles.bubbleNote}>
          {group.memberCount} {group.memberCount === 1 ? 'member' : 'members'}
        </Text>
      </Pressable>;
    })}
  </View>;
}

/** Members' initials placed around the yellow circle. */
export function Ring({ people, title, note }: {
  people: { userId: string; name: string; self: boolean }[];
  title: string;
  note: string;
}) {
  return <View style={styles.ring}>
    <View style={styles.disc}>
      <Text numberOfLines={3} style={styles.ringTitle}>{title}</Text>
      <Text style={styles.bubbleNote}>{note}</Text>
    </View>
    {people.map((person, index) => {
      const turn = (index / people.length) * 2 * Math.PI;
      const name = person.self ? 'You' : person.name;

      return <View
        key={person.userId}
        style={[styles.person, { left: 110 + 112 * Math.sin(turn), top: 112 - 112 * Math.cos(turn) }]}
      >
        <View style={[styles.avatar, { backgroundColor: bubbleColours[(index + 1) % bubbleColours.length] }]}>
          <Text style={styles.initial}>{name.slice(0, 1).toUpperCase()}</Text>
        </View>
        <Text numberOfLines={1} style={styles.personName}>{name}</Text>
      </View>;
    })}
  </View>;
}

/** The full-width pill button. Passing `chosen` makes it a small choice pill, yellow when chosen. */
export function Pill({ label, press, disabled = false, tone = 'navy', chosen }: {
  label: string;
  press(): void;
  disabled?: boolean;
  tone?: 'navy' | 'grey' | 'yellow' | 'red';
  chosen?: boolean;
}) {
  const choice = chosen !== undefined;
  const fill = choice ? (chosen ? 'yellow' : 'grey') : tone;

  return <Pressable
    accessibilityRole="button"
    accessibilityLabel={label}
    accessibilityState={{ disabled, selected: chosen }}
    disabled={disabled}
    onPress={press}
    style={({ pressed }) => [
      styles.pill,
      choice && styles.smallPill,
      { backgroundColor: colours[fill] },
      (disabled || pressed) && styles.dim,
    ]}
  >
    <Text style={[styles.pillText, (fill === 'grey' || fill === 'yellow') && { color: colours.navy }]}>
      {label}
      {chosen ? ' (selected)' : ''}
    </Text>
  </Pressable>;
}

/** The five states every screen in the design can show. */
export type ScreenState = 'loading' | 'empty' | 'error' | 'removed' | 'off';

const stateDefaults: Record<ScreenState, { title: string; text: string; action?: string }> = {
  loading: { title: 'Loading', text: 'This takes a moment.' },
  empty: { title: 'Nothing here yet', text: '' },
  error: { title: 'We couldn’t load this', text: 'Check your connection. Nothing you did is lost.', action: 'Try again' },
  removed: { title: 'You are no longer a member', text: 'You left this circle or the owner removed you.', action: 'Your circles' },
  off: { title: 'This feature is turned off', text: 'It is off for this circle.', action: 'Go back' },
};

/** One full-area state: a drawing, a title, a line of text and at most one button. */
export function StateView({ state, title, text, action, onAction }: {
  state: ScreenState;
  title?: string;
  text?: string;
  action?: string;
  onAction?: () => void;
}) {
  const fallback = stateDefaults[state];
  const button = action ?? fallback.action;

  return <View style={styles.state} accessibilityLiveRegion="polite">
    {state === 'loading'
      ? <ActivityIndicator size="large" color={colours.yellow} />
      : <View style={[styles.art, stateArt[state]]}>
        {state === 'empty' && <Text style={styles.ringTitle}>+</Text>}
        {state === 'error' && <View style={styles.crack} />}
        {state === 'removed' && <View style={styles.dot} />}
        {state === 'off' && <View style={styles.toggle}><View style={styles.knob} /></View>}
      </View>}
    <Text accessibilityRole="header" style={styles.stateTitle}>{title ?? fallback.title}</Text>
    <Text style={styles.stateText}>{text ?? fallback.text}</Text>
    {onAction && button && <Pill label={button} press={onAction} tone={state === 'empty' ? 'yellow' : 'navy'} />}
  </View>;
}

/** A bottom sheet for confirmations and short forms. The back button and the dimmed area both close it. */
export function Sheet({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  return <Modal transparent animationType="slide" visible onRequestClose={onClose}>
    <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} style={styles.shade} />
    <View style={styles.sheet} accessibilityViewIsModal>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 12 }}>
        <Text accessibilityRole="header" style={styles.stateTitle}>{title}</Text>
        {children}
      </ScrollView>
    </View>
  </Modal>;
}

/** A person's initial on a colour that stays the same for that person. */
export function Avatar({ name, id = name, size = 40 }: { name: string; id?: string; size?: number }) {
  const colour = bubbleColours[[...id].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % bubbleColours.length];

  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: colour, alignItems: 'center', justifyContent: 'center' }}>
    <Text style={[styles.initial, { fontSize: size * 0.4 }]}>{name.slice(0, 1).toUpperCase()}</Text>
  </View>;
}

const stateArt = StyleSheet.create({
  empty: { borderWidth: 2, borderStyle: 'dashed', borderColor: colours.inputBorder, backgroundColor: colours.grey },
  error: { backgroundColor: colours.yellow },
  removed: { backgroundColor: colours.yellow },
  off: { backgroundColor: colours.grey },
});

const styles = StyleSheet.create({
  state: { alignItems: 'center', justifyContent: 'center', gap: 10, paddingVertical: 56, paddingHorizontal: 24 },
  art: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center' },
  crack: { position: 'absolute', width: 7, height: 64, backgroundColor: '#ffffff', transform: [{ rotate: '18deg' }] },
  dot: { position: 'absolute', top: 0, right: -6, width: 18, height: 18, borderRadius: 9, backgroundColor: colours.navy },
  toggle: { width: 34, height: 18, borderRadius: 9, borderWidth: 2, borderColor: colours.muted, justifyContent: 'center', paddingHorizontal: 1 },
  knob: { width: 12, height: 12, borderRadius: 6, backgroundColor: colours.muted },
  stateTitle: { color: colours.navy, fontSize: 18, fontWeight: '700', textAlign: 'center' },
  stateText: { color: colours.muted, fontSize: 14, textAlign: 'center' },
  shade: { flex: 1, backgroundColor: 'rgba(23,25,47,0.5)' },
  sheet: { maxHeight: '75%', backgroundColor: '#ffffff', borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 24 },
  bubbles: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', gap: 14 },
  bubble: { alignItems: 'center', justifyContent: 'center', padding: 12 },
  bubbleName: { color: colours.navy, fontSize: 18, fontWeight: '700', textAlign: 'center' },
  bubbleBig: { fontSize: 28 },
  bubbleNote: { color: colours.navy, fontSize: 13, textAlign: 'center' },
  ring: { width: 280, height: 290, alignSelf: 'center' },
  disc: {
    position: 'absolute', left: 28, top: 36, width: 224, height: 224, borderRadius: 112,
    backgroundColor: colours.yellow, alignItems: 'center', justifyContent: 'center', padding: 36,
  },
  ringTitle: { color: colours.navy, fontSize: 22, fontWeight: '700', textAlign: 'center' },
  person: { position: 'absolute', width: 60, alignItems: 'center' },
  avatar: {
    width: 44, height: 44, borderRadius: 22, borderWidth: 2, borderColor: '#ffffff',
    alignItems: 'center', justifyContent: 'center',
  },
  initial: { color: colours.navy, fontWeight: '700', fontSize: 16 },
  personName: {
    color: colours.navy, fontSize: 11, backgroundColor: '#ffffff', borderRadius: 8,
    paddingHorizontal: 6, overflow: 'hidden',
  },
  pill: {
    minHeight: 52, borderRadius: 26, paddingHorizontal: 20, paddingVertical: 8,
    alignItems: 'center', justifyContent: 'center',
  },
  smallPill: { minHeight: 48, borderRadius: 24, paddingHorizontal: 16 },
  pillText: { color: '#ffffff', fontWeight: '700', fontSize: 15, textAlign: 'center' },
  dim: { opacity: 0.5 },
});
