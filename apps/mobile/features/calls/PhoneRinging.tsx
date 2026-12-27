import React, { useEffect, useRef, useState } from 'react';
import { AppState, StyleSheet, Text, Vibration, View } from 'react-native';
import { createCallApi } from '../../../../packages/calls-ui/api';
import { Ringer, type Circle, type RingingCall } from '../../../../packages/calls-ui/ringer';
import { isRinging } from '../../../../packages/calls-ui/model';
import type { MemberSessionAccess } from '../../../../packages/member-ui/session';
import { createNativeClient } from '../../../../packages/realtime-client/native';
import { memberControls } from '../../MemberControls';
import type { LoginController } from '../auth/controller';
import { controllerMemberSession } from '../shell/member-session';
import type { Answering } from './answering';

const { Button } = memberControls;

// Wait, buzz, pause, buzz, pause: repeated until the ringing stops.
const RING_PATTERN = [0, 600, 300, 600, 1500];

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
  const [active, setActive] = useState(AppState.currentState === 'active');
  const epoch = controller.sessionEpoch;

  useEffect(() => {
    const subscription = AppState.addEventListener('change', next => {
      if (next !== 'active') Vibration.cancel();
      setActive(next === 'active');
    });
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    let mounted = true;

    void controllerMemberSession(controller)
      .then(session => {
        const identity = session.identity;
        if (!mounted || !identity) return;

        member.current = session;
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

  /** Stop ringing here at once; the server then quiets the other devices. */
  function decline({ circle, call }: RingingCall) {
    ringer.current?.handle(call.id);
    if (!member.current) return;

    void createCallApi({ origin, groupId: circle.id, session: member.current })
      .decline(call.id)
      .catch(() => {});
  }

  return (
    <>
      {state.ringing.map(item => (
        <View key={item.call.id} style={styles.banner} accessibilityLiveRegion="assertive">
          <Text style={styles.title}>{item.circle.name}</Text>
          <Text>
            {(item.call.calleeId ? 'A member is calling only you' : 'Incoming call') +
              ` (${item.call.mode})` +
              (state.inCall ? '. Answering leaves your current call.' : '')}
          </Text>
          <Button
            label="Answer"
            disabled={false}
            press={() => {
              ringer.current?.handle(item.call.id);
              answer({ groupId: item.circle.id, callId: item.call.id });
            }}
          />
          <Button label="Decline" disabled={false} press={() => decline(item)} />
        </View>
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  banner: {
    padding: 16,
    gap: 10,
    borderRadius: 18,
    borderWidth: 2,
    borderColor: '#181818',
    backgroundColor: '#fffaf2',
  },
  title: { fontSize: 20, fontWeight: '700' },
});
