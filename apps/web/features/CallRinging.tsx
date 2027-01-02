import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { WorkspaceNavigation } from '../../../packages/browser/Workspace';
import { createCallApi } from '../../../packages/calls-ui/api';
import { IncomingCalls } from '../../../packages/calls-ui/IncomingCalls';
import { Ringer, type Circle, type RingingCall } from '../../../packages/calls-ui/ringer';
import type { NamedMember } from '../../../packages/member-ui/names';
import type { MemberSessionAccess } from '../../../packages/member-ui/session';
import { ConditionalSnapshots } from '../../../packages/realtime-client/snapshots';
import { createWebClient } from '../../../packages/realtime-client/web';

/** The shared ringing state and actions. */
interface Ringing {
  ringing: RingingCall[];
  inCall: boolean;
  /** The call the person chose to answer; its circle opens and joins it. */
  answering?: { groupId: string; callId: string; audioOnly?: boolean };
  answer(call: RingingCall, audioOnly?: boolean): void;
  joinStarted(groupId: string, callId: string): void;
  decline(call: RingingCall): void;
  /** Stop ringing for a call handled inside its circle. */
  handled(callId: string): void;
  /** The circle has tried to join, so it must not try again. */
  answered(): void;
}

const CallRinging = createContext<Ringing | undefined>(undefined);

/** Give the circle screen access to the call being answered. */
export const useCallRinging = () => useContext(CallRinging);

/** Watch all circles of the signed-in member for incoming calls. */
export function CallRingingProvider({
  session,
  feed,
  children,
}: {
  session: MemberSessionAccess;
  feed: { origin: string; socketUrl: string };
  children: ReactNode;
}) {
  const [state, setState] = useState<{ ringing: RingingCall[]; inCall: boolean }>({
    ringing: [],
    inCall: false,
  });

  const [answering, setAnswering] = useState<Ringing['answering']>();
  const ringer = useRef<Ringer | undefined>(undefined);
  const identity = session.identity;

  useEffect(() => {
    if (!identity) return;

    const snapshots = new ConditionalSnapshots();
    const origin = import.meta.env.VITE_CALLS_ORIGIN ?? '';

    const next = new Ringer({
      selfId: identity.userId,
      active: (groupId, signal) => createCallApi({ origin, groupId, session }).active(signal),
      circles: async signal =>
        (
          await snapshots.json<{ items: Circle[] }>(
            (import.meta.env.VITE_GROUPS_ORIGIN ?? '') + '/v1/groups',
            {
              signal,
              credentials: 'omit',
              headers: { Authorization: 'Bearer ' + (await session.access(signal)) },
            },
          )
        ).items,
      members: async (groupId, signal) =>
        (
          await snapshots.json<{ items: NamedMember[] }>(
            `${import.meta.env.VITE_GROUPS_ORIGIN ?? ''}/v1/groups/${groupId}/members`,
            {
              signal,
              credentials: 'omit',
              headers: { Authorization: 'Bearer ' + (await session.access(signal)) },
            },
          )
        ).items,
      feed: ({ changed, denied }) =>
        createWebClient({
          actorKey: identity.userId + '/' + identity.sessionId,
          apiOrigin: feed.origin,
          socketUrl: feed.socketUrl,
          token: signal => session.access(signal),
          // The read itself updates the ringer, so there is nothing left to apply.
          snapshot: changed,
          apply: () => {},
          clear: () => {},
          state: status => {
            if (status === 'denied') denied();
          },
        }),
      update: (ringing, inCall) => setState({ ringing, inCall }),
    });

    ringer.current = next;
    next.start();

    return () => next.close();
  }, [session, identity?.userId, identity?.sessionId, feed.origin, feed.socketUrl]);

  // The actions used by the ringing bar and by the circle screen.
  const value = useMemo<Ringing>(
    () => ({
      ...state,
      answering,
      joinStarted: (groupId, callId) => {
        ringer.current?.handle(callId);
        setAnswering({ groupId, callId });
      },
      answer: ({ circle, call }, audioOnly) => {
        ringer.current?.handle(call.id);
        setAnswering({ groupId: circle.id, callId: call.id, audioOnly });
      },
      decline: ({ circle, call }) => {
        ringer.current?.handle(call.id);

        // If this fails the call still stays quiet here; only other devices keep ringing.
        void createCallApi({ origin: import.meta.env.VITE_CALLS_ORIGIN ?? '', groupId: circle.id, session })
          .decline(call.id)
          .catch(() => {});
      },
      handled: callId => ringer.current?.handle(callId),
      answered: () => setAnswering(undefined),
    }),
    [state, answering, session],
  );

  return <CallRinging.Provider value={value}>{children}</CallRinging.Provider>;
}

/** Show the ringing bar and open the circles page when a call is answered. */
export function RingingBar() {
  const calls = useCallRinging();
  const navigate = useContext(WorkspaceNavigation);

  if (!calls) return null;

  // Drawn outside the menu, so it floats above every page.
  return createPortal(
    <IncomingCalls
      modal
      ringing={calls.ringing}
      inCall={calls.inCall}
      decline={calls.decline}
      answer={(call, audioOnly) => {
        calls.answer(call, audioOnly);
        navigate?.('Groups');
      }}
    />,
    document.body,
  );
}
