import React, { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { CallController, type CallState } from './controller';
import { messages } from './messages';
import type { CallApi, Participant, RoomFactory } from './model';
import { useRinging } from './useRinging';
import { memberName, type NamedMember } from '../member-ui/names';
import { useWorkspaceHold } from '../member-ui/hold';
import './calls.css';

/** A circle member as the call screen needs them. */
export type CallMember = NamedMember;
export { memberName };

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
      {person.video ? <video
        ref={element}
        autoPlay
        playsInline
        muted
        aria-label={`Video of ${name}`}
      /> : <span className="call-avatar" aria-hidden="true">
        {name.slice(0, 1)}
      </span>}
      <strong>{name}</strong>
      <span>{person.micOn ? (person.speaking ? 'Speaking' : 'Microphone on') : 'Muted'}</span>
    </li>
  );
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
export function Calls({
  api,
  createRoom,
  members,
  selfId,
  version,
  answering,
  answeringAudioOnly,
  answered,
  handled,
  activityChanged,
}: {
  api: CallApi;
  createRoom: RoomFactory;
  members: CallMember[];
  selfId: string;
  version: number;
  /** A call already answered on the ringing bar; join it at once. */
  answering?: string;
  /** The person answered a video call without their camera. */
  answeringAudioOnly?: boolean;
  answered?: () => void;
  /** Called when the member joins or declines here, so the ringing bar stops. */
  handled?: (callId: string) => void;
  /** Lets circle navigation preserve access to controls for an existing call. */
  activityChanged?: (active: boolean) => void;
}) {
  const [controller, setController] = useState<CallController>();

  useEffect(() => {
    const next = new CallController(api, createRoom);
    setController(next);

    /** Check again when the user comes back to the tab. */
    const focus = () => {
      void next.refresh();
    };

    /** Leave while the page is closing; the server sweeper is the backup. */
    const hide = () => {
      void next.leave(true);
    };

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
  useEffect(() => {
    void controller?.refresh();
  }, [controller, version]);

  useEffect(() => {
    if (!controller || !answering) return;

    answered?.();
    void controller.answer(answering, answeringAudioOnly);
  }, [controller, answering]);

  return controller
    ? <CallPanel
        controller={controller}
        members={members}
        selfId={selfId}
        handled={handled}
        activityChanged={activityChanged}
      />
    : null;
}

/** Draw the controller's state and forward button presses to it. */
function CallPanel({
  controller,
  members,
  selfId,
  handled,
  activityChanged,
}: {
  controller: CallController;
  members: CallMember[];
  selfId: string;
  handled?: (callId: string) => void;
  activityChanged?: (active: boolean) => void;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  const { call, phase, notice, busy } = state;
  const ringing = useRinging(call, selfId) && !state.declined;
  const joined = phase === 'in-call' || phase === 'reconnecting';
  const active = joined || phase === 'connecting';
  useEffect(() => activityChanged?.(active), [activityChanged, active]);
  const selectId = useId();
  useWorkspaceHold(joined || phase === 'connecting', 'You are in a call.');
  const [picked, setPicked] = useState('');
  const others = members.filter(person => person.userId !== selfId);
  // Treat a person who left the member list as no longer chosen.
  const calleeId = others.some(person => person.userId === picked) ? picked : '';
  const direct = Boolean(call?.calleeId);
  // Ending cuts off everyone, so it is asked first. The question belongs to one call only.
  const [endAsked, setEndAsked] = useState<string>();
  const confirmingEnd = joined && !!call && endAsked === call.id;
  const endButton = useRef<HTMLButtonElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);

  useEffect(() => {
    if (!joined) setEndAsked(undefined);
  }, [joined]);

  // Keep the keyboard in place: start on the safe answer, also after a failed try has
  // re-enabled it, and go back to the first button when the question closes.
  useEffect(() => {
    if (confirmingEnd && !busy) keepButton.current?.focus();
    else if (!confirmingEnd && wasConfirming.current) endButton.current?.focus();
    wasConfirming.current = confirmingEnd;
  }, [confirmingEnd, busy]);

  return (
    <article className="call-panel" data-phase={joined ? 'joined' : phase} data-notice={notice || undefined} aria-label="Calls">
      <h2>Calls</h2>
      <p role="status" aria-live="polite" className="call-sr">
        {announcement(state, ringing)}
      </p>
      {notice && <p role="alert">{messages[notice]}</p>}
      {notice === 'unavailable' && !joined && (
        <button type="button" onClick={() => void controller.refresh()}>
          Try again
        </button>
      )}
      {phase === 'loading' && <p>Checking for a call…</p>}
      {phase === 'connecting' && (
        <>
          <p>Connecting…</p>
          <button type="button" className="call-leave" onClick={() => void controller.leave()}>
            Cancel
          </button>
        </>
      )}

      {phase === 'idle' && !call && (
        <>
          <div className="call-actions">
            <button type="button" disabled={busy} onClick={() => void controller.start('audio')}>
              Start audio call
            </button>
            <button type="button" disabled={busy} onClick={() => void controller.start('video')}>
              Start video call
            </button>
          </div>
          {others.length > 0 && (
            <div className="call-actions">
              <label htmlFor={selectId}>Call one person</label>
              <select id={selectId} value={calleeId} onChange={event => setPicked(event.target.value)}>
                <option value="">Choose a member…</option>
                {others.map(person => (
                  <option key={person.userId} value={person.userId}>
                    {memberName(members, person.userId)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={busy || !calleeId}
                onClick={() => void controller.start('audio', calleeId)}
              >
                Audio call
              </button>
              <button
                type="button"
                disabled={busy || !calleeId}
                onClick={() => void controller.start('video', calleeId)}
              >
                Video call
              </button>
            </div>
          )}
        </>
      )}

      {phase === 'idle' && call && (
        <div className={state.declined ? 'call-actions' : 'call-banner'}>
          <p>
            <strong>
              {ringing ? (direct ? 'Incoming one-to-one call' : 'Incoming call') : 'Call in progress'}
            </strong>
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
          {call?.status === 'ringing' && (
            <p>
              {call.calleeId ? `Ringing ${memberName(members, call.calleeId)}…` : 'Ringing your circle…'}
            </p>
          )}
          {!direct && !!call?.declinedCount && (
            <p>
              {call.declinedCount === 1 ? '1 person declined.' : `${call.declinedCount} people declined.`}
            </p>
          )}
          {state.micBlocked && <p>
            Microphone blocked. You can still listen. Allow it in your browser, then press Unmute.
          </p>}
          {state.cameraBlocked && <p>Camera blocked. Allow it in your browser, then turn the camera on.</p>}
          {state.audioBlocked && (
            <button type="button" onClick={() => void controller.turnOnSound()}>
              Turn on sound
            </button>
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
            <button type="button" className="call-leave" onClick={() => void controller.leave()}>
              {direct ? 'Hang up' : 'Leave call'}
            </button>
            {!direct && !confirmingEnd && (
              <button ref={endButton} type="button" disabled={busy} onClick={() => setEndAsked(call?.id)}>
                End for everyone
              </button>
            )}
          </div>
          {!direct && confirmingEnd && (
            <div className="call-actions" role="group" aria-label="End the call for everyone">
              <p>End the call for everyone?</p>
              <button type="button" disabled={busy} onClick={() => void controller.end()}>
                End call
              </button>
              <button ref={keepButton} type="button" disabled={busy} onClick={() => setEndAsked(undefined)}>
                Keep talking
              </button>
            </div>
          )}
        </>
      )}
    </article>
  );
}
