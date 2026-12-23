import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CallController, type CallState, type Notice } from './controller';
import { isRinging, type Call, type CallApi, type Participant, type RoomFactory } from './model';
import './calls.css';

export interface CallMember {
  userId: string;
  role: string;
  displayName?: string;
}

const messages: Record<Exclude<Notice, ''>, string> = {
  full: 'This call is full. Try again when someone leaves.',
  disabled: 'Calls are turned off for this group.',
  ended: 'The call ended.',
  unanswered: 'No one joined the call.',
  denied: 'You no longer have access to this call.',
  group_unavailable: 'Calls open when this circle has enough members.',
  unavailable: 'Calls are unavailable right now.',
  connect_failed: 'Could not connect to the call. Check your network and join again.',
  disconnected: 'You were disconnected. Join again to continue.',
  end_denied: 'Only the person who started the call or the circle owner can end it for everyone.',
};

/** Name a person from the member list without ever showing a raw user id. */
export function memberName(members: CallMember[], userId: string): string {
  const index = members.findIndex(member => member.userId === userId);
  const member = members[index];

  if (!member) return 'Member';
  if (member.displayName && member.displayName !== userId) return member.displayName;

  return member.role === 'owner' ? 'Circle owner' : `Member ${index + 1}`;
}

/** Show one participant with their picture, name, and speaking and mute marks. */
function Tile({ person, name }: { person: Participant; name: string }) {
  const element = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const target = element.current;
    if (!target || !person.video) return;

    person.video.attach(target);
    return () => person.video!.detach(target);
  }, [person.video]);

  return (
    <li className="call-tile" data-speaking={person.speaking} data-mic={person.micOn ? 'on' : 'off'}>
      {person.video
        ? <video ref={element} autoPlay playsInline muted aria-label={`Video of ${name}`} />
        : <span className="call-avatar" aria-hidden="true">{name.slice(0, 1)}</span>}
      <strong>{name}</strong>
      <span>{person.micOn ? (person.speaking ? 'Speaking' : 'Microphone on') : 'Muted'}</span>
    </li>
  );
}

/** Tell whether this member is being rung, and update when the ring time ends. */
function useRinging(call: Call | undefined, selfId: string): boolean {
  const [, update] = useState(0);
  const ringing = call !== undefined && isRinging(call, selfId);
  const until = call?.ringsUntil;

  useEffect(() => {
    if (!ringing || !until) return;

    const timer = setTimeout(() => update(count => count + 1), Date.parse(until) - Date.now() + 50);
    return () => clearTimeout(timer);
  }, [ringing, until]);

  return ringing;
}

/** Pick the sentence that screen readers hear when the call changes. */
function announcement({ call, phase, notice }: CallState, ringing: boolean): string {
  if (notice === 'ended' || notice === 'unanswered') return messages[notice];
  if (phase === 'in-call') return 'You are in the call.';
  if (phase === 'reconnecting') return 'Reconnecting.';
  if (call) return ringing ? 'Incoming call.' : 'Call in progress.';

  return '';
}

/** The call area of one circle. The parent must key it by group. */
export function Calls({ api, createRoom, members, selfId, version, answering, answered, handled }: {
  api: CallApi;
  createRoom: RoomFactory;
  members: CallMember[];
  selfId: string;
  version: number;
  /** A call already answered on the ringing bar; join it at once. */
  answering?: string;
  answered?: () => void;
  /** Called when the member joins or declines here, so the ringing bar stops. */
  handled?: (callId: string) => void;
}) {
  const [controller, setController] = useState<CallController>();

  useEffect(() => {
    const next = new CallController(api, createRoom);
    setController(next);

    /** Check again when the user comes back to the tab. */
    const focus = () => { void next.refresh(); };
    /** Leave while the page is closing; the server sweeper is the backup. */
    const hide = () => { void next.leave(true); };
    window.addEventListener('focus', focus);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', focus);

    return () => {
      window.removeEventListener('focus', focus);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', focus);
      next.dispose();
    };
  }, [api, createRoom]);

  // The version rises with every live group update, including call start and end.
  useEffect(() => { void controller?.refresh(); }, [controller, version]);

  useEffect(() => {
    if (!controller || !answering) return;

    answered?.();
    void controller.answer(answering);
  }, [controller, answering]);

  return controller
    ? <CallPanel controller={controller} members={members} selfId={selfId} handled={handled} />
    : null;
}

/** Draw the controller's state and forward button presses to it. */
function CallPanel({ controller, members, selfId, handled }: {
  controller: CallController;
  members: CallMember[];
  selfId: string;
  handled?: (callId: string) => void;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const { call, phase, notice, busy } = state;
  const ringing = useRinging(call, selfId) && !state.declined;
  const joined = phase === 'in-call' || phase === 'reconnecting';

  return (
    <article className="call-panel" aria-label="Calls">
      <h2>Calls</h2>
      <p role="status" aria-live="polite" className="call-sr">{announcement(state, ringing)}</p>
      {notice && <p role="alert">{messages[notice]}</p>}
      {notice === 'unavailable' && !joined && (
        <button type="button" onClick={() => void controller.refresh()}>Try again</button>
      )}
      {phase === 'loading' && <p>Checking for a call…</p>}
      {phase === 'connecting' && (
        <>
          <p>Connecting…</p>
          <button type="button" onClick={() => void controller.leave()}>Cancel</button>
        </>
      )}

      {phase === 'idle' && !call && (
        <div className="call-actions">
          <button type="button" disabled={busy} onClick={() => void controller.start('audio')}>
            Start audio call
          </button>
          <button type="button" disabled={busy} onClick={() => void controller.start('video')}>
            Start video call
          </button>
        </div>
      )}

      {phase === 'idle' && call && (
        <div className={state.declined ? 'call-actions' : 'call-banner'}>
          <p>
            <strong>{ringing ? 'Incoming call' : 'Call in progress'}</strong>
            {' · ' + call.mode}
            {ringing && ' · from ' + memberName(members, call.startedBy)}
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              handled?.(call.id);
              void controller.join();
            }}
          >
            Join
          </button>
          {ringing && (
            <button
              type="button"
              onClick={() => {
                handled?.(call.id);
                void controller.decline();
              }}
            >
              Decline
            </button>
          )}
        </div>
      )}

      {joined && (
        <>
          {phase === 'reconnecting' && <p>Reconnecting…</p>}
          {call?.status === 'ringing' && <p>Ringing your circle…</p>}
          {!!call?.declinedCount && (
            <p>{call.declinedCount === 1 ? '1 person declined.' : `${call.declinedCount} people declined.`}</p>
          )}
          {state.micBlocked && <p>Microphone blocked. You can still listen. Allow it in your browser, then press Unmute.</p>}
          {state.cameraBlocked && <p>Camera blocked. Allow it in your browser, then turn the camera on.</p>}
          {state.audioBlocked && (
            <button type="button" onClick={() => void controller.turnOnSound()}>Turn on sound</button>
          )}
          <ul className="call-tiles" aria-label="People in the call">
            {state.participants.map(person => (
              <Tile
                key={person.id}
                person={person}
                name={person.id === selfId ? 'You' : memberName(members, person.id)}
              />
            ))}
          </ul>
          <div className="call-actions">
            <button type="button" onClick={() => void controller.toggleMicrophone()}>
              {state.micOn ? 'Mute microphone' : 'Unmute microphone'}
            </button>
            {call?.mode === 'video' && (
              <button type="button" onClick={() => void controller.toggleCamera()}>
                {state.cameraOn ? 'Turn camera off' : 'Turn camera on'}
              </button>
            )}
            <button type="button" onClick={() => void controller.leave()}>Leave call</button>
            <button type="button" disabled={busy} onClick={() => void controller.end()}>End for everyone</button>
          </div>
        </>
      )}
    </article>
  );
}
