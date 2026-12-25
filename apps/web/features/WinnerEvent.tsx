import React, { useEffect, useRef } from 'react';
import type { Poll } from '../../../packages/polls-ui/model';
import type { PollProps } from '../../../packages/polls-ui/usePolls';
import { useWinnerEvent } from '../../../packages/events-ui/useWinnerEvent';
import type { WinnerDraft } from '../../../packages/events-ui/winner';

const makeKey = () => crypto.randomUUID();

export function WinnerEvent({ props, poll, close, completed, denied }: {
  props: PollProps; poll: Poll; close(): void; completed(): void; denied(): void;
}) {
  const ui = useWinnerEvent(props, poll, makeKey);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => { if (ui.created || ui.exists) completed(); }, [ui.created, ui.exists]);
  useEffect(() => { if (ui.denied) denied(); }, [ui.denied]);
  const field = (label: string, name: keyof WinnerDraft, type = 'text') =>
    <label>{label}<input type={type} value={ui.draft[name]} disabled={ui.busy}
      onChange={event => ui.change(name, event.target.value)} /></label>;

  return <div className="poll-detail">
    <h3 ref={heading} tabIndex={-1}>Event from winner</h3>
    {ui.error && <p role="alert" className="poll-error">{ui.error}</p>}
    {ui.created ? <p role="status">Event created · {ui.created.details.title}</p> :
      !ui.denied && !ui.exists && <form className="poll-form" noValidate
        onSubmit={event => { event.preventDefault(); void ui.submit(); }}>
        {field('Event title', 'title')}
        {ui.draft.title.length > 120 && <small>Shorten the title to 120 characters before creating.</small>}
        {field('Place', 'place')}
        {field('Event date', 'date', 'date')}
        {field('Event time', 'time', 'time')}
        {field('Timezone (IANA)', 'timeZone')}
        {field('Reminder minutes before (blank for none)', 'reminder')}
        <button type="submit" disabled={ui.busy}>{ui.busy ? 'Creating…' : 'Create event'}</button>
      </form>}
    <button type="button" disabled={ui.busy} onClick={close}>{ui.created || ui.exists || ui.denied ? 'Done' : 'Cancel'}</button>
  </div>;
}
