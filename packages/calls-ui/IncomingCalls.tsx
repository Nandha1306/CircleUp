import React, { useEffect } from 'react';
import type { RingingCall } from './ringer';
import { startRingtone } from './ringtone';
import './calls.css';

/** The ringing bar above every page: one row for each circle that is calling. */
export function IncomingCalls({
  ringing,
  inCall,
  answer,
  decline,
}: {
  ringing: RingingCall[];
  inCall: boolean;
  answer: (call: RingingCall, audioOnly?: boolean) => void;
  decline: (call: RingingCall) => void;
}) {
  // No ring sound while the person is talking in another call.
  const sound = ringing.length > 0 && !inCall;

  useEffect(() => (sound ? startRingtone() : undefined), [sound]);

  return (
    <section className="call-ringing" aria-label="Incoming calls" aria-live="assertive">
      {ringing.map(item => (
        <div className="call-banner" key={item.call.id}>
          <p>
            <strong>{item.circle.name}</strong>
            {item.call.calleeId
              ? `: ${item.caller ?? 'a member'} is calling only you (${item.call.mode})`
              : item.call.mode === 'video'
                ? ' is starting a video call'
                : ' is starting an audio call'}
            {!item.call.calleeId && item.caller && `. ${item.caller} is calling`}
            {inCall && '. Answering leaves your current call.'}
          </p>
          {item.call.mode === 'video' ? (
            <>
              <button type="button" onClick={() => answer(item, true)}>
                Audio
              </button>
              <button type="button" onClick={() => answer(item)}>
                Video
              </button>
            </>
          ) : (
            <button type="button" onClick={() => answer(item)}>
              Answer
            </button>
          )}
          <button type="button" onClick={() => decline(item)}>
            Decline
          </button>
        </div>
      ))}
    </section>
  );
}
