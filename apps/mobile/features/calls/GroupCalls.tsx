import React, { useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { createCallApi } from '../../../../packages/calls-ui/api';
import { CallController } from '../../../../packages/calls-ui/controller';
import { messages } from '../../../../packages/calls-ui/messages';
import { useRinging } from '../../../../packages/calls-ui/useRinging';
import { memberName, type NamedMember } from '../../../../packages/member-ui/names';
import type { MemberSessionAccess } from '../../../../packages/member-ui/session';
import { memberControls } from '../../MemberControls';
import { Pill } from '../shell/phoneUi';
import { AnsweringCall } from './answering';
import { CallTile } from './CallTile';
import { createNativeRoom } from './native-room';

const { Button, Line } = memberControls;

/** The circle and signed-in member the calls panel works for. */
type Props = {
  groupId: string;
  members: NamedMember[];
  version: number;
  session: MemberSessionAccess;
  origin?: string;
  activityChanged?: (active: boolean) => void;
};

/** Connect the shared call logic to this phone and this circle. */
export function GroupCalls({
  groupId,
  members,
  version,
  session,
  origin = '',
  activityChanged,
}: Props) {
  const [controller, setController] = useState<CallController>();

  const api = useMemo(() => createCallApi({ origin, groupId, session }), [origin, groupId, session]);

  useEffect(() => {
    const next = new CallController(api, createNativeRoom);
    setController(next);

    // The call may have changed while the app was in the background.
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') void next.refresh();
    });

    return () => {
      listener.remove();
      next.dispose();
    };
  }, [api]);

  const { call: answering, joined } = useContext(AnsweringCall);
  const callId = answering?.groupId === groupId ? answering.callId : undefined;

  // Join a call that was accepted on the ringing banner, once.
  useEffect(() => {
    if (!controller || !callId) return;

    joined();
    void controller.answer(callId, answering?.audioOnly);
  }, [controller, callId]);

  // The version rises with every live update, including call start and end.
  useEffect(() => {
    void controller?.refresh();
  }, [controller, version]);

  if (!controller) return null;

  return (
    <CallPanel
      controller={controller}
      members={members}
      selfId={session.identity?.userId ?? ''}
      activityChanged={activityChanged}
    />
  );
}

/** Draw the call state and send button presses to the controller. */
function CallPanel({
  controller,
  members,
  selfId,
  activityChanged,
}: {
  controller: CallController;
  members: NamedMember[];
  selfId: string;
  activityChanged?: (active: boolean) => void;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState);
  const { setInCall } = useContext(AnsweringCall);
  const { call, phase, notice, busy } = state;

  const ringing = useRinging(call, selfId) && !state.declined;
  const joined = phase === 'in-call' || phase === 'reconnecting';
  useEffect(() => {
    setInCall?.(joined || phase === 'connecting');
    return () => setInCall?.(false);
  }, [setInCall, joined, phase]);
  const active = joined || phase === 'connecting';
  useEffect(() => activityChanged?.(active), [activityChanged, active]);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState('');
  const others = members.filter(person => person.userId !== selfId);
  // Treat a person who left the member list as no longer chosen.
  const calleeId = others.some(person => person.userId === picked) ? picked : '';
  const direct = Boolean(call?.calleeId);
  // Ending cuts off everyone, so it is asked first. The question belongs to one call only.
  const [endAsked, setEndAsked] = useState<string>();
  const confirmingEnd = joined && !!call && endAsked === call.id;
  useEffect(() => {
    if (!joined) setEndAsked(undefined);
  }, [joined]);

  return (
    <View style={[styles.panel, joined && styles.inCall, ringing && styles.ringing]}>
      <Text accessibilityRole="header" style={[styles.heading, joined && styles.light]}>
        Calls
      </Text>

      {/* An empty string outside <Text> can crash React Native, so compare it. */}
      {notice !== '' && <Text accessibilityRole="alert" style={joined && styles.light}>{messages[notice]}</Text>}

      {notice === 'unavailable' && !joined && (
        <Button label="Try again" disabled={busy} press={() => void controller.refresh()} />
      )}

      {phase === 'loading' && <Line text="Checking for a call…" />}

      {phase === 'connecting' && (
        <>
          <Line text="Connecting…" />
          <Button label="Cancel" disabled={false} press={() => void controller.leave()} />
        </>
      )}

      {phase === 'idle' && !call && (
        <>
          <Button label="Start audio call" disabled={busy} press={() => void controller.start('audio')} />
          <Button label="Start video call" disabled={busy} press={() => void controller.start('video')} />

          {others.length > 0 && calleeId === '' && !picking && (
            <Button label="Call one person" disabled={busy} press={() => setPicking(true)} />
          )}

          {others.length > 0 && calleeId === '' && picking && (
            <>
              {others.map(person => (
                <Button
                  key={person.userId}
                  label={memberName(members, person.userId)}
                  disabled={busy}
                  press={() => setPicked(person.userId)}
                />
              ))}

              <Button label="Back" disabled={false} press={() => setPicking(false)} />
            </>
          )}

          {others.length > 0 && calleeId !== '' && (
            <>
              <Button
                label={'Audio call ' + memberName(members, calleeId)}
                disabled={busy}
                press={() => {
                  setPicking(false);
                  setPicked('');
                  void controller.start('audio', calleeId);
                }}
              />

              <Button
                label={'Video call ' + memberName(members, calleeId)}
                disabled={busy}
                press={() => {
                  setPicking(false);
                  setPicked('');
                  void controller.start('video', calleeId);
                }}
              />

              <Button label="Back" disabled={false} press={() => setPicked('')} />
            </>
          )}
        </>
      )}

      {phase === 'idle' && call && (
        <>
          <Line
            text={
              ringing
                ? (direct ? 'Incoming one-to-one call from ' : 'Incoming call from ') +
                  memberName(members, call.startedBy)
                : 'Call in progress'
            }
          />

          <Button label="Join" disabled={busy} press={() => void controller.join()} />

          {ringing && (
            <Button label="Decline" disabled={busy} press={() => void controller.decline()} />
          )}
        </>
      )}

      {joined && (
        <>
          {phase === 'reconnecting' && <Text style={styles.light}>Reconnecting…</Text>}
          {call?.status === 'ringing' && (
            <Text style={styles.light}>
              {call.calleeId ? `Ringing ${memberName(members, call.calleeId)}…` : 'Ringing your circle…'}
            </Text>
          )}

          {state.micBlocked && (
            <Text style={styles.light}>Microphone blocked. Allow it in Settings. You can still listen.</Text>
          )}

          {state.cameraBlocked && (
            <Text style={styles.light}>Camera blocked. Allow it in Settings.</Text>
          )}

          <View style={styles.tiles}>
            {state.participants.map(person => (
              <CallTile
                key={person.id}
                person={person}
                compact={state.participants.length > 1}
                name={person.id === selfId ? 'You' : memberName(members, person.id)}
              />
            ))}
          </View>

          <View style={styles.controls}>
            <Pill
              tone="grey"
              label={state.micOn ? 'Mute microphone' : 'Unmute microphone'}
              press={() => void controller.toggleMicrophone()}
            />

            {call?.mode === 'video' && (
              <Pill
                tone="grey"
                label={state.cameraOn ? 'Turn camera off' : 'Turn camera on'}
                press={() => void controller.toggleCamera()}
              />
            )}

            <Pill
              tone="red"
              label={direct ? 'Hang up' : 'Leave call'}
              press={() => void controller.leave()}
            />
          </View>

          {!direct && !confirmingEnd && (
            <Pill tone="red" label="End for everyone" disabled={busy} press={() => setEndAsked(call?.id)} />
          )}

          {!direct && confirmingEnd && (
            <View style={styles.controls}>
              <Text accessibilityRole="alert" style={styles.light}>End the call for everyone?</Text>
              <Pill tone="red" label="End call" disabled={busy} press={() => void controller.end()} />
              <Pill tone="grey" label="Keep talking" disabled={busy} press={() => setEndAsked(undefined)} />
            </View>
          )}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    padding: 16,
    gap: 12,
    borderRadius: 18,
    backgroundColor: '#f7f8fb',
  },
  heading: { fontSize: 24, fontWeight: '700' },
  inCall: { backgroundColor: '#17192f' },
  ringing: { borderWidth: 2, borderColor: '#ffcc2f' },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  light: { color: '#ffffff' },
  controls: { gap: 10 },
});
