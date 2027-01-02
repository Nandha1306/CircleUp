import React from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { winningOption } from '../../../packages/events-ui/winner';
import { WinnerEvent } from './WinnerEvent';
import { Sheet, StateView } from './shell/phoneUi';
import { canVote, pollHeadline, pollStatus, type Poll } from '../../../packages/polls-ui/model';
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
  // Nothing to show at all: the failure takes the whole area instead of a line above it.
  const failed = !!ui.error && !ui.editing && !ui.denied && (ui.selected ? !poll : !ui.items.length);
  const alert = !!ui.error && <Text accessibilityRole="alert" style={styles.error}>{ui.error}</Text>;
  // A form or question is low on the screen. Its message goes beside its button, not out of sight at the top.
  const alertInPlace = ui.editing || (!!poll && ui.confirming);
  // The empty state has its own New poll button, so the top one steps aside.
  const empty = !ui.loading && !ui.error && !ui.items.length;
  /** One list row with its own Vote or See result button. */
  const row = (item: Poll) => <View key={item.id} style={styles.row}>
    <View style={styles.rowHeading}><Text style={[styles.label, styles.flex]}>{item.question}</Text>
      <Text style={styles.badge}>{canVote(item, ui.now) ? 'Open' : 'Closed'}</Text></View>
    <Text>{canVote(item, ui.now) ? `${item.totalVotes} votes · closes ${new Date(item.closesAt).toLocaleString()}`
      : pollHeadline(item, 'won') ?? pollStatus(item, ui.now)}</Text>
    <Action label={(canVote(item, ui.now) ? 'Vote: ' : 'See result: ') + item.question}
      disabled={ui.busy} press={() => ui.open(item.id)} />
  </View>;
  const open = ui.items.filter(item => canVote(item, ui.now));
  const closed = ui.items.filter(item => !canVote(item, ui.now));
  return <View style={styles.panel}>
    <Text style={styles.circle}>{props.groupName}</Text>
    <Text accessibilityRole="header" style={styles.heading}>{ui.editing ? 'New poll' : poll ? pollHeadline(poll) ?? poll.question : 'Polls'}</Text>
    {ui.removed ? <StateView state="removed" text={`You left ${props.groupName} or the owner removed you.`} />
      : failed ? <StateView state="error" title={ui.selected ? 'We couldn’t load the poll' : 'We couldn’t load the polls'}
          text={ui.error} onAction={ui.refresh} />
      : !alertInPlace && alert}
    {ui.busy && <Text accessibilityLiveRegion="polite">{ui.editing ? 'Starting your poll…' : 'Updating poll…'}</Text>}
    {ui.loading && !ui.error && !ui.editing && (ui.selected ? !poll : !ui.items.length)
      && <StateView state="loading" title={ui.selected ? 'Loading the poll' : 'Loading polls'} />}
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
      {alert}
      <Action label="Create poll" disabled={ui.busy} press={ui.submit} />
      <Action label="Cancel" disabled={ui.busy} press={() => ui.edit(false)} />
    </> : ui.selected ? <>
      <Action label="Back to polls" disabled={ui.busy} press={() => { setWinnerOpen(''); ui.back(); }} />
      {poll && <>
        {!!pollHeadline(poll) && <Text>{poll.question}</Text>}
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
          {ui.confirming ? <Sheet title="Close this poll permanently?" onClose={() => ui.askClose(false)}>
            <Text>Voting will end and results will become final.</Text>
            {alert}
            <Action label="Cancel" disabled={ui.busy} press={() => ui.askClose(false)} />
            <Action label="Confirm close" disabled={ui.busy} press={ui.close} />
          </Sheet> : canVote(poll, ui.now) && <Action label="Close poll" disabled={ui.busy} press={() => ui.askClose(true)} />}
        </>}
        {winningOption(poll) && (winnerOpen === poll.id
          ? <WinnerEvent key={poll.id} props={props} poll={poll}
              close={() => setWinnerOpen('')} completed={() => completed(poll.id)} denied={ui.refresh} />
          : !completedPolls.has(poll.id) && <Action label="Create event from winner"
              disabled={ui.busy} press={() => setWinnerOpen(poll.id)} />)}
        {!props.readOnly && poll.state === 'closed' && (poll.result === 'tie' || poll.result === 'no_votes') &&
          <Action label={poll.result === 'tie' ? 'Vote again' : 'Ask again'} disabled={ui.busy} press={() => ui.again(poll)} />}
        <Action label="Refresh results" disabled={ui.busy} press={ui.refresh} />
      </>}
    </> : <>
      {!props.readOnly && !empty && <Action label="New poll" disabled={ui.busy} press={() => ui.edit(true)} />}
      <Action label="Refresh polls" disabled={ui.loading || ui.busy} press={ui.refresh} />
      {empty && <StateView
        state="empty"
        title="No polls yet"
        text="Ask a question and let the circle decide."
        action="New poll"
        onAction={props.readOnly ? undefined : () => ui.edit(true)}
      />}
      {open.length > 0 && <><Text accessibilityRole="header" style={styles.label}>Open</Text>{open.map(row)}</>}
      {closed.length > 0 && <><Text accessibilityRole="header" style={styles.label}>Closed</Text>{closed.map(row)}</>}
      {ui.hasMore && <Action label="Load more polls" disabled={ui.loading || ui.busy} press={ui.more} />}
    </>)}
  </View>;
}

const styles = StyleSheet.create({
  panel: { padding: 16, borderRadius: 18, backgroundColor: '#ffffff', gap: 12, borderWidth: 1, borderColor: '#e5e8ef' },
  circle: { color: '#2348d6', fontWeight: '600' },
  heading: { color: '#0e1b2d', fontSize: 24, fontWeight: '700' },
  label: { color: '#0e1b2d', fontWeight: '600', fontSize: 16 },
  field: { gap: 6 }, row: { gap: 8, paddingTop: 12, borderTopWidth: 1, borderColor: '#e5e8ef' },
  rowHeading: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  flex: { flex: 1 },
  badge: { backgroundColor: '#f0f1f4', borderRadius: 16, color: '#142335', fontSize: 12, paddingHorizontal: 10, paddingVertical: 5 },
  input: { minHeight: 48, padding: 12, borderWidth: 1, borderColor: '#a6afbf', color: '#0e1b2d', borderRadius: 10 },
  button: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderWidth: 1, borderColor: '#a6afbf', borderRadius: 10, backgroundColor: '#fff' },
  buttonText: { color: '#0e1b2d', fontWeight: '600' }, disabled: { opacity: 0.55 }, error: { color: '#8d2922' },
});
