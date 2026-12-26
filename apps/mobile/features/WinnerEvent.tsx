import React, { useEffect } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { Poll } from '../../../packages/polls-ui/model';
import type { PollProps } from '../../../packages/polls-ui/usePolls';
import { useWinnerEvent } from '../../../packages/events-ui/useWinnerEvent';
import type { WinnerDraft } from '../../../packages/events-ui/winner';

const makeKey = () => 'event-' + Date.now() + '-' + Math.random().toString(36).slice(2);

export function WinnerEvent({ props, poll, close, completed, denied }: {
  props: PollProps; poll: Poll; close(): void; completed(): void; denied(): void;
}) {
  const ui = useWinnerEvent(props, poll, makeKey);
  useEffect(() => { if (ui.created || ui.exists) completed(); }, [ui.created, ui.exists]);
  useEffect(() => { if (ui.denied) denied(); }, [ui.denied]);
  const field = (label: string, name: keyof WinnerDraft, placeholder?: string) =>
    <View style={styles.field}><Text style={styles.label}>{label}</Text>
      <TextInput accessibilityLabel={label} value={ui.draft[name]} editable={!ui.busy}
        placeholder={placeholder} onChangeText={value => ui.change(name, value)} style={styles.input} />
    </View>;
  const button = (label: string, press: () => void) =>
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: ui.busy }} disabled={ui.busy}
      onPress={press} style={styles.button}><Text style={styles.label}>{label}</Text></Pressable>;

  return <View style={styles.panel}>
    <Text accessibilityRole="header" style={styles.label}>Event from winner</Text>
    {!!ui.error && <Text accessibilityRole="alert">{ui.error}</Text>}
    {ui.created ? <Text accessibilityLiveRegion="polite">Event created · {ui.created.details.title}</Text> :
      !ui.denied && !ui.exists && <>
        {field('Event title', 'title')}
        {ui.draft.title.length > 120 && <Text>Shorten the title to 120 characters before creating.</Text>}
        {field('Place', 'place')}
        {field('Event date (YYYY-MM-DD)', 'date', '2027-01-16')}
        {field('Event time (HH:MM)', 'time', '12:30')}
        {field('Timezone (IANA)', 'timeZone')}
        {field('Reminder minutes before (blank for none)', 'reminder')}
        {button(ui.busy ? 'Creating…' : 'Create event', () => { void ui.submit(); })}
      </>}
    {button(ui.created || ui.exists || ui.denied ? 'Done' : 'Cancel', close)}
  </View>;
}

const styles = StyleSheet.create({
  panel: { gap: 12, padding: 12, borderWidth: 1, borderColor: '#d8c7ad', borderRadius: 12 },
  field: { gap: 6 }, label: { color: '#181818', fontWeight: '600' },
  input: { minHeight: 48, padding: 12, borderWidth: 1, borderColor: '#b3a38b', color: '#181818', borderRadius: 10 },
  button: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderWidth: 1,
    borderColor: '#b3a38b', borderRadius: 10, backgroundColor: '#fff' },
});
