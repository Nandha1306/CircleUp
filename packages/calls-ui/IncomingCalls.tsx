import React, { useEffect, useState } from 'react';
import type { RingingCall } from './ringer';
import { startRingtone } from './ringtone';
import './calls.css';
import { Dialog } from '../browser/ui';

/** The ringing bar above every page: one row for each circle that is calling. */
export function IncomingCalls({
  ringing,
  inCall,
  answer,
  decline,
  modal = false,
}: {
  ringing: RingingCall[];
  inCall: boolean;
  /** Web can show the incoming preview as a modal, with a banner after dismissal. */
  modal?: boolean;
  answer: (call: RingingCall, audioOnly?: boolean) => void;
  decline: (call: RingingCall) => void;
}) {
  // No ring sound while the person is talking in another call.
  const sound = ringing.length > 0 && !inCall;

  useEffect(() => (sound ? startRingtone() : undefined), [sound]);

  const [dismissed, setDismissed] = useState('');
  const callsKey = ringing.map(item => item.call.id).sort().join('/');
  const previewing = modal && Boolean(callsKey) && dismissed !== callsKey;

  const content = (
    <section className={previewing ? 'call-incoming-preview' : 'call-ringing'} aria-label="Incoming calls" aria-live="assertive">
      {ringing.map(item => (
        <div className="call-banner" key={item.call.id}>
          <span className="call-ringing-avatar" aria-hidden="true">
            {(item.caller || item.circle.name).slice(0, 1).toUpperCase()}
          </span>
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
  return previewing ? <Dialog title="Incoming call" onClose={() => setDismissed(callsKey)}>
    {content}
    <button type="button" className="call-preview-close" onClick={() => setDismissed(callsKey)}>Close call preview</button>
  </Dialog> : content;
}
