import React, { useEffect, useRef } from 'react';
import {
  choices,
  counts,
  fields,
  labels,
  useEventScreen,
  when,
  type EventProps,
} from '../../../packages/events-ui/screen';
import { placeLabel, placeText, usePlaces } from '../../../packages/events-ui/usePlaces';
import { Dialog } from '../../../packages/browser/ui';
import './group-events.css';
import { useCallRinging } from './CallRinging';

/** Small line icon used across the events screen, drawn as an SVG path. */
function Icon({ kind }: { kind: 'calendar' | 'place' | 'arrow' | 'reload' }) {
  const paths = {
    calendar:
      'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM7 3v4m10-4v4M3 10h18M8 15h2m4 0h2',
    place: 'M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0ZM15 10a3 3 0 1 1-6 0a3 3 0 1 1 6 0Z',
    arrow: 'm9 6 6 6-6 6',
    reload: 'M20 10a8 8 0 1 0-1 7M20 4v6h-6',
  };

  return <svg
    viewBox="0 0 24 24"
    width="20"
    height="20"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d={paths[kind]} />
  </svg>;
}

/** A new random key per write, so a retried request is not applied twice. */
const makeKey = () => crypto.randomUUID();

/** Ask the browser for the position once. */
const locate = () =>
  new Promise<{ latitude: number; longitude: number }>((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(({ coords }) => resolve(coords), reject, {
      timeout: 10_000,
      maximumAge: 300_000,
    }),
  );

/** Recommended places under the Place field; choosing one fills the field. */
function PlacePicker({ session, disabled, choose }: Pick<EventProps, 'session'> & {
  disabled: boolean;
  choose(text: string): void;
}) {
  const { places, message, busy, load } = usePlaces({ origin: '', session, locate });

  return <div className="ev-places">
    <button type="button" className="ev-quiet" disabled={disabled || busy} onClick={() => load(false)}>
      Recommended places
    </button>
    <button type="button" className="ev-quiet" disabled={disabled || busy} onClick={() => load(true)}>
      Places near me
    </button>
    <p role="status">{busy ? 'Loading places…' : message}</p>
    {!!places?.length && <ul aria-label="Recommended places">
      {places.map(place => <li key={place.id}>
        <button type="button" className="ev-quiet" disabled={disabled} onClick={() => choose(placeText(place))}>
          {placeLabel(place)}
        </button>
      </li>)}
    </ul>}
  </div>;
}

/** Web events screen of one circle: list, detail with RSVP and calls, and the form for new and edited events. */
export function GroupEvents(props: EventProps) {
  // The browser always uses the same-origin APISIX proxy, even in a direct Groups test.
  const ui = useEventScreen({ ...props, origin: '' }, makeKey);
  const calls = useCallRinging();
  const { detail, editing, busy, denied } = ui;
  const heading = useRef<HTMLHeadingElement>(null);
  const screen = denied ? 'denied' : editing ? 'create' : detail?.id ?? 'list';
  const previous = useRef(screen);

  // Move keyboard and screen-reader focus to the heading when the view changes.
  useEffect(() => {
    if (previous.current !== screen) heading.current?.focus();
    previous.current = screen;
  }, [screen]);

  return <section className="circle-events" aria-label="Circle events">
    <div className="ev-top">
      <div>
        <div className="ev-circle">
          <Icon kind="calendar" />
          {props.groupName}
        </div>
        <h2 tabIndex={-1} ref={heading}>
          {denied ? 'Events unavailable' : editing ? ui.editingSaved ? 'Edit event' : 'New event' : detail?.details.title ?? 'Events'}
        </h2>
      </div>
      {!denied && <div className="ev-actions">
        {editing ? <button type="button" className="ev-quiet" disabled={busy} onClick={() => ui.edit(false)}>
          Cancel
        </button> : detail ? <button type="button" className="ev-quiet" disabled={busy} onClick={ui.back}>
          Back to events
        </button> : <>
          <div role="group" aria-label="Event period">
            <button type="button" className={ui.period === 'upcoming' ? undefined : 'ev-quiet'}
              aria-pressed={ui.period === 'upcoming'} disabled={busy}
              onClick={() => ui.changePeriod('upcoming')}>Upcoming</button>
            <button type="button" className={ui.period === 'past' ? undefined : 'ev-quiet'}
              aria-pressed={ui.period === 'past'} disabled={busy}
              onClick={() => ui.changePeriod('past')}>Past</button>
          </div>
          <button
            type="button"
            className="ev-quiet"
            aria-label="Refresh events"
            disabled={busy}
            onClick={ui.refresh}
          >
            <Icon kind="reload" />
          </button>
        </>}
      </div>}
    </div>
    {(ui.validation || ui.error || denied) && <p className="ev-error" role="alert">
      {ui.validation || ui.error || 'You no longer have access to these events.'}
      {!denied && !editing && ui.canRetry && <button className="ev-quiet" disabled={busy} onClick={ui.retry}>
        Try again
      </button>}
    </p>}
    <div role="status">
      {ui.starting === 'notify'
        ? 'Sending notification…'
        : ui.starting
          ? `Starting ${ui.starting} call…`
          : busy
            ? 'Updating events…'
            : !denied && !editing && ui.notice}
    </div>
    {!denied && <div className={detail ? undefined : 'ev-columns'}>
      {!detail && !(editing && ui.editingSaved) && <div className="ev-list">
        {!ui.items.length && !busy && !ui.error && <div className="ev-empty">
          <strong>No events yet</strong>
          <span>Create the first plan for your circle.</span>
        </div>}
        {ui.items.map(event => {
          const date = new Date(event.details.startsAt);

          return <button
            className="ev-row"
            type="button"
            disabled={busy}
            key={event.id}
            onClick={() => ui.open(event.id)}
          >
            <span className="ev-date" aria-hidden="true">
              {date.toLocaleDateString(undefined, { month: 'short' })}
              <b>{date.getDate()}</b>
            </span>
            <span className="ev-summary">
              <strong>{event.details.title}</strong>
              {event.cancelledAt && <span className="ev-cancelled">Cancelled</span>}
              <time dateTime={event.details.startsAt}>{when(event)}</time>
              <span>{event.details.place}</span>
            </span>
            <span className="ev-counts">{counts(event)}</span>
            <Icon kind="arrow" />
          </button>;
        })}
        {ui.hasMore && <button type="button" className="ev-quiet ev-more" disabled={busy} onClick={ui.more}>
          Load more events
        </button>}
      </div>}
      {!detail && !editing && <aside className="ev-new">
        <h3>New event</h3>
        <p>Say what, where and when. Your circle can answer.</p>
        <button type="button" disabled={busy} onClick={() => ui.edit(true)}>
          <span aria-hidden="true">+</span> New event
        </button>
      </aside>}
      {editing ? <Dialog title={ui.editingSaved ? 'Edit event' : 'New event'} onClose={() => { if (!busy) ui.edit(false); }}><form
        className="ev-form"
        onSubmit={event => {
          event.preventDefault();
          void ui.submit();
        }}
        noValidate
      >
        <button type="button" className="ev-close" disabled={busy} onClick={() => ui.edit(false)}>Close</button>
        {(['title', 'place', 'date', 'time'] as const).map(key => <label key={key}>
          {fields[key]}
          <input
            required
            type={key === 'date' || key === 'time' ? key : 'text'}
            placeholder={
              key === 'title' ? 'Sunday picnic' : key === 'place' ? 'Riverside park' : undefined
            }
            disabled={busy}
            value={ui.draft[key]}
            onChange={event => ui.change(key, event.target.value)}
            maxLength={key === 'title' ? 120 : key === 'place' ? 200 : undefined}
          />
        </label>)}
        <PlacePicker
          session={props.session}
          disabled={busy}
          choose={text => ui.change('place', text)}
        />
        <fieldset className="ev-reminders" disabled={busy}>
          <legend>Reminders</legend>
          {ui.reminderOptions.map(option => <label key={option.minutes}>
            <input
              type="checkbox"
              checked={ui.reminderMinutes.includes(option.minutes)}
              onChange={() => ui.toggleReminder(option.minutes)}
            />
            {option.label}
          </label>)}
        </fieldset>
        <div className="ev-submit">
          <span>{ui.editingSaved ? 'Event time zone' : 'Local time'} · {ui.formTimeZone}</span>
          <button type="submit" disabled={busy}>
            {ui.editingSaved ? 'Save changes' : 'Create event'}
          </button>
        </div>
        {ui.editingSaved && <button type="button" className="ev-cancel-edit" disabled={busy} onClick={ui.requestCancel}>
          Cancel this event
        </button>}
      </form></Dialog> : detail ? <div className="ev-detail">
        {detail.cancelledAt && <p className="ev-cancelled">Cancelled</p>}
        <div className="ev-detail-art" aria-hidden="true" />
        <div className="ev-meta">
          <time dateTime={detail.details.startsAt}>
            <Icon kind="calendar" />
            {when(detail)}
          </time>
          <div>
            <Icon kind="place" />
            {detail.details.place}
          </div>
        </div>
        {detail.cancelledAt ? <p>Answers before it was cancelled: {counts(detail)}</p> : <fieldset disabled={busy}>
          <legend>Can you make it?</legend>
          <span className="ev-spoken" aria-live="polite">
            {counts(detail)}
          </span>
          <div className="ev-options">
            {choices.map(choice => <button
              key={choice}
              type="button"
              onClick={() => ui.answer(choice)}
              aria-label={'RSVP ' + labels[choice]}
            >
              {labels[choice]} <span>{detail.rsvpCounts[choice]}</span>
            </button>)}
          </div>
        </fieldset>}
        {ui.answers.length > 0 && <ul className="ev-answers" aria-label="Who answered">
          {ui.answers.map(line => <li key={line}>{line}</li>)}
        </ul>}
        {calls && !detail.cancelledAt && <fieldset className="ev-call" disabled={busy || calls.inCall || Boolean(calls.answering)}>
          <legend>Start call</legend>
          <div className="ev-options">
            {(['audio', 'video'] as const).map(mode => <button
              key={mode}
              type="button"
              onClick={() =>
                ui.startCall(mode, id => {
                  calls.joinStarted(props.groupId, id);

                  document
                    .querySelector<HTMLElement>('.call-panel')
                    ?.scrollIntoView({ block: 'center' });
                })
              }
            >
              Start {mode} call
            </button>)}
          </div>
          <small>
            {calls.inCall
              ? 'Use the Calls section to manage your call.'
              : 'Rings the members of this circle.'}
          </small>
        </fieldset>}
        {!detail.cancelledAt && <div className="ev-announce">
          {!ui.confirmingNotify ? <button type="button" disabled={busy} onClick={ui.requestNotify}>
            Notify everyone
          </button> : <div role="group" aria-labelledby="ev-notify-heading">
            <h3 id="ev-notify-heading">Confirm notification</h3>
            <p>Send an inbox notification to other eligible members of this circle? You won’t receive a copy.</p>
            <button type="button" disabled={busy} onClick={() => void ui.confirmNotify()}>
              Send notification
            </button>
            <button type="button" className="ev-quiet" disabled={busy} onClick={ui.cancelNotify}>
              Cancel notification
            </button>
          </div>}
        </div>}
        {detail.canManage && !detail.cancelledAt && <div className="ev-announce">
          <>
            <button type="button" className="ev-quiet" disabled={busy} onClick={ui.editEvent}>
              Edit event
            </button>
            <button type="button" className="ev-quiet" disabled={busy} onClick={ui.requestCancel}>
              Cancel event
            </button>
          </>
        </div>}
      </div> : null}
    </div>}
    {ui.confirmingCancel && <Dialog title="Cancel this event?" onClose={ui.keepEvent}>
      <div className="ev-confirm">
        <p>It stays in the list marked as cancelled, and other members are told. This cannot be undone.</p>
        <button type="button" className="ev-danger" disabled={busy} onClick={ui.confirmCancel}>Cancel the event</button>
        <button type="button" className="ev-quiet" disabled={busy} onClick={ui.keepEvent}>Keep it</button>
      </div>
    </Dialog>}
  </section>;
}
