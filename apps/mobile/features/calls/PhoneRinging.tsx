import React, { useEffect, useRef, useState } from 'react';
import { AppState, Modal, Pressable, StyleSheet, Text, Vibration, View } from 'react-native';
import { createCallApi } from '../../../../packages/calls-ui/api';
import { Ringer, type Circle, type RingingCall } from '../../../../packages/calls-ui/ringer';
import { isRinging } from '../../../../packages/calls-ui/model';
import type { NamedMember } from '../../../../packages/member-ui/names';
import type { MemberSessionAccess } from '../../../../packages/member-ui/session';
import { createNativeClient } from '../../../../packages/realtime-client/native';
import type { LoginController } from '../auth/controller';
import { choiceIsFor, onCallChoice, type CallChoice } from './incoming-call';
import { stopRingNotice } from '../notifications/ring-notice';
import { controllerMemberSession } from '../shell/member-session';
import type { Answering } from './answering';
import { declineSession, PendingDeclines } from './pending-decline';

// Wait, buzz, pause, buzz, pause: repeated until the ringing stops.
const RING_PATTERN = [0, 600, 300, 600, 1500];

/** A round call button with its name underneath. */
function RoundButton({ label, press, colour }: { label: string; press(): void; colour: string }) {
  return <View style={styles.action}>
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={press}
      style={[styles.round, { backgroundColor: colour }]}
    >
      <Text style={styles.glyph}>{label === 'Decline' ? '✕' : '✓'}</Text>
    </Pressable>
    <Text style={styles.actionText}>{label}</Text>
  </View>;
}

/** Ring on every signed-in screen while the app is open, and offer Answer and Decline. */
export function PhoneRinging({
  controller,
  origin,
  answer,
}: {
  controller: LoginController;
  origin: string;
  answer(call: Answering): void;
}) {
  const [state, setState] = useState<{ ringing: RingingCall[]; inCall: boolean }>({
    ringing: [],
    inCall: false,
  });
  const ringer = useRef<Ringer | undefined>(undefined);
  const member = useRef<MemberSessionAccess | undefined>(undefined);
  const declines = useRef<PendingDeclines | undefined>(undefined);
  const [active, setActive] = useState(AppState.currentState === 'active');
  const [choice, setChoice] = useState<(CallChoice & { epoch: number })>();
  const epoch = controller.sessionEpoch;

  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {
      if (next !== 'active') Vibration.cancel();
      // A sleeping phone misses live updates, so look for a call at once.
      else void ringer.current?.refresh();
      setActive(next === 'active');
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => onCallChoice(next => {
    if (controller.sessionEpoch !== epoch) return;
    setChoice({ ...next, epoch });
    void ringer.current?.refresh();
  }), [controller, epoch]);

  useEffect(() => {
    let mounted = true;

    void controllerMemberSession(controller)
      .then(session => {
        const identity = session.identity;
        if (!mounted || !identity || controller.sessionEpoch !== epoch) return;

        const current = () => mounted && controller.sessionEpoch === epoch;
        member.current = declineSession(session, current);
        declines.current = new PendingDeclines({
          current,
          quiet: callId => ringer.current?.handle(callId),
          send: async item => {
            if (!current() || !member.current || !isRinging(item.call, identity.userId)) return;
            // Token refresh can outlast the ring. Recheck the action deadline after it too.
            const actionSession = declineSession(member.current, () =>
              current() && isRinging(item.call, identity.userId));
            await createCallApi({ origin, groupId: item.circle.id, session: actionSession })
              .decline(item.call.id);
          },
        });
        ringer.current = new Ringer({
          selfId: identity.userId,
          active: (groupId, signal) => createCallApi({ origin, groupId, session }).active(signal),
          circles: async signal => {
            const response = await fetch(origin + '/v1/groups', {
              signal,
              credentials: 'omit',
              headers: { Authorization: 'Bearer ' + (await session.access(signal)) },
            });
            if (!response.ok) throw new Error('Circles unavailable');

            return ((await response.json()) as { items: Circle[] }).items;
          },
          members: async (groupId, signal) => {
            const response = await fetch(`${origin}/v1/groups/${groupId}/members`, {
              signal,
              credentials: 'omit',
              headers: { Authorization: 'Bearer ' + (await session.access(signal)) },
            });
            if (!response.ok) throw new Error('Members unavailable');

            return ((await response.json()) as { items: NamedMember[] }).items;
          },
          feed: ({ changed, denied }) =>
            createNativeClient({
              actorKey: identity.userId + '/' + identity.sessionId,
              apiOrigin: origin,
              socketUrl: origin.replace(/^http/, 'ws') + '/v1/realtime/socket',
              token: signal => session.access(signal),
              // The read itself updates the ringer, so there is nothing left to apply.
              snapshot: changed,
              apply: () => {},
              clear: () => {},
              state: status => {
                if (status === 'denied') denied();
              },
            }),
          update: (ringing, inCall) => {
            if (mounted) setState({ ringing, inCall });
          },
        });
        ringer.current.start();
      })
      // Without a session there is nothing to ring for; the shell shows sign-in.
      .catch(() => {});

    return () => {
      mounted = false;
      declines.current?.close();
      declines.current = undefined;
      member.current = undefined;
      ringer.current?.close();
      ringer.current = undefined;
    };
  }, [controller, epoch, origin]);

  // No buzzing while the person is already talking.
  const buzz = active && !state.inCall && state.ringing.some(({ call }) =>
    !!member.current?.identity && isRinging(call, member.current.identity.userId),
  );

  useEffect(() => {
    if (!buzz) return;

    Vibration.vibrate(RING_PATTERN, true);

    return () => Vibration.cancel();
  }, [buzz]);

  const ringsUntil = Math.max(0, ...state.ringing.map(({ call }) => Date.parse(call.ringsUntil)));

  // The notice makes the sound. It must end when the call is answered, declined or over.
  useEffect(() => {
    if (!ringsUntil) return;

    return () => { void stopRingNotice(ringsUntil).catch(() => {}); };
  }, [ringsUntil]);

  /** Stop ringing here at once; the server then quiets the other devices. */
  function decline({ circle, call }: RingingCall) {
    if (!member.current?.identity || controller.sessionEpoch !== epoch ||
      !isRinging(call, member.current.identity.userId)) return;
    declines.current?.add({ circle, call });
  }

  /** Stop ringing here and open the circle's call, with or without the camera. */
  function pickUp({ circle, call }: RingingCall, audioOnly?: boolean) {
    ringer.current?.handle(call.id);
    answer({ groupId: circle.id, callId: call.id, ...(audioOnly ? { audioOnly } : {}) });
  }

  // Carry out what was pressed on the page over the lock screen, once this app has found the same call.
  useEffect(() => {
    if (choice && (choice.epoch !== epoch || controller.sessionEpoch !== epoch)) {
      setChoice(undefined);
      return;
    }
    const matches = choice ? state.ringing.filter(({ call }) => choiceIsFor(choice, call)) : [];
    // The private notice carries an expiry, not identifiers. Ambiguous matches must never act.
    const item = matches.length === 1 ? matches[0] : undefined;
    if (!choice || !item) return;

    setChoice(undefined);
    if (!choice.answer) decline(item);
    // A video call first asks here: with the camera or without.
    else if (item.call.mode === 'audio') pickUp(item);
  }, [choice, state.ringing, epoch]);

  return (
    <>
      {state.ringing.length > 0 && (
        <Modal
          visible
          animationType="slide"
          // Back silences this phone without declining the call for the member.
          onRequestClose={() => state.ringing.forEach(({ call }) => {
            ringer.current?.handle(call.id);
          })}
        >
          <View style={styles.screen}>
            {state.ringing.map(item => (
              <View key={item.call.id} style={styles.banner} accessibilityLiveRegion="assertive">
                <Text style={styles.title}>{item.circle.name}</Text>
                <Text style={styles.message}>
                  {(item.call.calleeId
                    ? `${item.caller ?? 'A member'} is calling only you`
                    : item.caller ? `${item.caller} is calling` : 'Incoming call') +
                    ` (${item.call.mode})` +
                    (state.inCall ? '. Answering leaves your current call.' : '')}
                </Text>
                <View style={styles.actions}>
                  <RoundButton label="Decline" colour="#c62f26" press={() => decline(item)} />
                  {item.call.mode === 'video' && (
                    <RoundButton label="Audio" colour="#5a5e72" press={() => pickUp(item, true)} />
                  )}
                  <RoundButton
                    label={item.call.mode === 'video' ? 'Video' : 'Answer'}
                    colour="#17192f"
                    press={() => pickUp(item)}
                  />
                </View>
              </View>
            ))}
          </View>
        </Modal>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#ffcc2f', justifyContent: 'center', padding: 24, gap: 24 },
  banner: { alignItems: 'center', gap: 16 },
  title: { color: '#17192f', fontSize: 32, fontWeight: '700', textAlign: 'center' },
  message: { color: '#17192f', fontSize: 16, textAlign: 'center' },
  actions: { flexDirection: 'row', gap: 56, marginTop: 40 },
  action: { alignItems: 'center', gap: 8 },
  round: { width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center' },
  glyph: { color: '#ffffff', fontSize: 30, fontWeight: '700' },
  actionText: { color: '#17192f', fontWeight: '700' },
});
