import React from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { winningOption } from '../../../packages/events-ui/winner';
import { WinnerEvent } from './WinnerEvent';
import { canVote, pollStatus } from '../../../packages/polls-ui/model';
import { usePollScreen, type PollProps } from '../../../packages/polls-ui/usePolls';

const makeKey = () => 'poll-' + Date.now() + '-' + Math.random().toString(36).slice(2);
function Action({ label, press, disabled = false }: { label: string; press(): void; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled}
    onPress={press} style={[styles.button, disabled && styles.disabled]}><Text style={styles.buttonText}>{label}</Text></Pressable>;
}

export function GroupPolls(props: PollProps) {
  return <PollPanel key={props.session.identity?.userId + '/' + props.session.identity?.sessionId + '/' + props.groupId} {...props} />;
}

function PollPanel(props: PollProps) {
  const ui = usePollScreen(props, makeKey);
  const poll = ui.detail;
  const [winnerOpen, setWinnerOpen] = React.useState('');
  const [completedPolls, setCompletedPolls] = React.useState<Set<string>>(() => new Set());
  const completed = (id: string) => setCompletedPolls(previous => new Set(previous).add(id));
  React.useEffect(() => { setWinnerOpen(''); }, [ui.selected, ui.denied]);
  const field = (label: string, value: string, change: (value: string) => void, maxLength: number, placeholder?: string) =>
    <View style={styles.field}><Text style={styles.label}>{label}</Text>
      <TextInput accessibilityLabel={label} style={styles.input} value={value} onChangeText={change}
        maxLength={maxLength} editable={!ui.busy} placeholder={placeholder} /></View>;
  return <View style={styles.panel}>
    <Text style={styles.circle}>{props.groupName}</Text>
    <Text accessibilityRole="header" style={styles.heading}>{ui.editing ? 'New poll' : poll?.question ?? 'Polls'}</Text>
    {!!ui.error && <Text accessibilityRole="alert" style={styles.error}>{ui.error}</Text>}
    {(ui.busy || ui.loading) && <Text accessibilityLiveRegion="polite">{ui.busy ? 'Updating poll…' : 'Loading polls…'}</Text>}
    {!ui.denied && (ui.editing ? <>
      {field('Question', ui.draft.question, value => ui.change('question', value), 200)}
      {ui.draft.options.map((option, index) => <View key={index} style={styles.field}>
        {field('Option ' + (index + 1), option, value => ui.change('options', ui.draft.options.map((item, i) => i === index ? value : item)), 120)}
        {ui.draft.options.length > 2 && <Action label={'Remove option ' + (index + 1)} disabled={ui.busy}
          press={() => ui.change('options', ui.draft.options.filter((_, i) => i !== index))} />}
      </View>)}
      {ui.draft.options.length < 10 && <Action label="Add option" disabled={ui.busy} press={() => ui.change('options', [...ui.draft.options, ''])} />}
      {field('Closing date (YYYY-MM-DD)', ui.draft.date, value => ui.change('date', value), 10, '2027-01-16')}
      {field('Closing time (HH:MM, 24-hour)', ui.draft.time, value => ui.change('time', value), 5, '12:30')}
      <Text>Local time · {Intl.DateTimeFormat().resolvedOptions().timeZone}</Text>
      <Action label="Create poll" disabled={ui.busy} press={ui.submit} />
      <Action label="Cancel" disabled={ui.busy} press={() => ui.edit(false)} />
    </> : ui.selected ? <>
      <Action label="Back to polls" disabled={ui.busy} press={() => { setWinnerOpen(''); ui.back(); }} />
      {poll && <>
        <Text style={styles.label}>{pollStatus(poll, ui.now)}</Text>
        <Text>Closes {new Date(poll.closesAt).toLocaleString()} · {poll.totalVotes} votes</Text>
        <Text style={styles.label}>{canVote(poll, ui.now) ? 'Cast or change your vote' : 'Results'}</Text>
        {poll.options.map(option => <View key={option.id} style={styles.row}>
          <Text>{option.label} · {option.votes} votes{poll.myOptionId === option.id ? ' · Your vote' : ''}</Text>
          {canVote(poll, ui.now) && <Action label={'Vote for ' + option.label}
            disabled={ui.busy || poll.myOptionId === option.id} press={() => ui.vote(option.id)} />}
        </View>)}
        {poll.state !== 'closed' && <>
          <Text>Only the creator or circle owner can close a poll while an active member.</Text>
          {ui.confirming ? <View style={styles.row}>
            <Text style={styles.label}>Close this poll permanently?</Text>
            <Text>Voting will end and results will become final.</Text>
            <Action label="Cancel" disabled={ui.busy} press={() => ui.askClose(false)} />
            <Action label="Confirm close" disabled={ui.busy} press={ui.close} />
          </View> : canVote(poll, ui.now) && <Action label="Close poll" disabled={ui.busy} press={() => ui.askClose(true)} />}
        </>}
        {winningOption(poll) && (winnerOpen === poll.id
          ? <WinnerEvent key={poll.id} props={props} poll={poll}
              close={() => setWinnerOpen('')} completed={() => completed(poll.id)} denied={ui.refresh} />
          : !completedPolls.has(poll.id) && <Action label="Create event from winner"
              disabled={ui.busy} press={() => setWinnerOpen(poll.id)} />)}
        <Action label="Refresh results" disabled={ui.busy} press={ui.refresh} />
      </>}
    </> : <>
      {!props.readOnly && <Action label="New poll" disabled={ui.busy} press={() => ui.edit(true)} />}
      <Action label="Refresh polls" disabled={ui.loading || ui.busy} press={ui.refresh} />
      {!ui.loading && !ui.error && !ui.items.length && <Text>No polls yet</Text>}
      {ui.items.map(item => <View key={item.id} style={styles.row}>
        <Text style={styles.label}>{item.question}</Text>
        <Text>{pollStatus(item, ui.now)} · {item.totalVotes} votes</Text>
        <Action label={'View ' + item.question} disabled={ui.busy} press={() => ui.open(item.id)} />
      </View>)}
      {ui.hasMore && <Action label="Load more polls" disabled={ui.loading || ui.busy} press={ui.more} />}
    </>)}
  </View>;
}

const styles = StyleSheet.create({
  panel: { padding: 16, borderRadius: 18, backgroundColor: '#fffaf2', gap: 12, borderWidth: 1, borderColor: '#d8c7ad' },
  circle: { color: '#38533f', fontWeight: '600' },
  heading: { color: '#181818', fontSize: 24, fontWeight: '700' },
  label: { color: '#181818', fontWeight: '600', fontSize: 16 },
  field: { gap: 6 }, row: { gap: 8, paddingTop: 12, borderTopWidth: 1, borderColor: '#d8c7ad' },
  input: { minHeight: 48, padding: 12, borderWidth: 1, borderColor: '#b3a38b', color: '#181818', borderRadius: 10 },
  button: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderWidth: 1, borderColor: '#b3a38b', borderRadius: 10, backgroundColor: '#fff' },
  buttonText: { color: '#181818', fontWeight: '600' }, disabled: { opacity: 0.55 }, error: { color: '#8d2922' },
});
