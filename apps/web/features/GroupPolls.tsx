import React, { useEffect, useRef } from 'react';
import { winningOption } from '../../../packages/events-ui/winner';
import { WinnerEvent } from './WinnerEvent';
import { Dialog, StateView } from '../../../packages/browser/ui';
import { canVote, pollHeadline, pollStatus, type Poll } from '../../../packages/polls-ui/model';
import { usePollScreen, type PollProps } from '../../../packages/polls-ui/usePolls';
import './group-polls.css';

const makeKey = () => crypto.randomUUID();

export function GroupPolls(props: PollProps) {
  return <PollPanel key={props.session.identity?.userId + '/' + props.session.identity?.sessionId + '/' + props.groupId}
    {...props} origin="" />;
}

function PollPanel(props: PollProps) {
  const ui = usePollScreen(props, makeKey);
  const heading = useRef<HTMLHeadingElement>(null);
  const screen = ui.editing ? 'create' : ui.selected || 'list';
  const previous = useRef(screen);
  const cancelClose = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (previous.current !== screen) heading.current?.focus();
    previous.current = screen;
  }, [screen]);
  useEffect(() => {
    if (ui.confirming) cancelClose.current?.focus();
    else if (wasConfirming.current) closeButton.current?.focus();
    wasConfirming.current = ui.confirming;
  }, [ui.confirming]);
  const poll = ui.detail;
  const [winnerOpen, setWinnerOpen] = React.useState('');
  const [completedPolls, setCompletedPolls] = React.useState<Set<string>>(() => new Set());
  const completed = (id: string) => setCompletedPolls(previous => new Set(previous).add(id));
  React.useEffect(() => { setWinnerOpen(''); }, [ui.selected, ui.denied]);
  // Nothing to show at all: the failure takes the whole area instead of a line above it.
  const failed = !!ui.error && !ui.editing && !ui.denied && (ui.selected ? !poll : !ui.items.length);
  // The empty state has its own New poll button, so the top one steps aside.
  const empty = !ui.loading && !ui.error && !ui.items.length;
  /** One list row with its own Vote or See result button. */
  const row = (item: Poll) => <div className="poll-row" key={item.id}>
    <div className="poll-row-heading"><strong>{item.question}</strong><span className="poll-badge">{canVote(item, ui.now) ? 'Open' : 'Closed'}</span></div>
    <span>{canVote(item, ui.now) ? `${item.totalVotes} votes · closes ${new Date(item.closesAt).toLocaleString()}`
      : pollHeadline(item, 'won') ?? pollStatus(item, ui.now)}</span>
    <div className="poll-bars" aria-label="Vote totals">{item.options.map(option => <div className="poll-bar" key={option.id}>
      <span>{option.label}</span><meter min={0} max={Math.max(1, item.totalVotes)} value={option.votes}>{option.votes}</meter><b>{option.votes}</b>
    </div>)}</div>
    <button aria-label={(canVote(item, ui.now) ? 'Vote: ' : 'See result: ') + item.question}
      disabled={ui.busy} onClick={() => ui.open(item.id)}>{canVote(item, ui.now) ? 'Vote' : 'See result'}</button>
  </div>;
  const open = ui.items.filter(item => canVote(item, ui.now));
  const closed = ui.items.filter(item => !canVote(item, ui.now));
  return <section className="circle-polls" aria-label="Circle polls">
    <div className="poll-top">
      <div><div className="poll-circle">{props.groupName}</div>
        <h2 ref={heading} tabIndex={-1}>{ui.editing ? 'New poll' : poll ? pollHeadline(poll) ?? poll.question : 'Polls'}</h2>
      </div>
      {!ui.denied && <div className="poll-actions">
        {ui.editing || ui.selected ? null
          : <><button onClick={ui.refresh} disabled={ui.loading || ui.busy}>Refresh polls</button>
            {!props.readOnly && !empty && <button onClick={() => ui.edit(true)} disabled={ui.busy}>New poll</button>}</>}
      </div>}
    </div>
    {ui.removed ? <StateView state="removed" text={`You left ${props.groupName} or the owner removed you.`} />
      : failed ? <StateView state="error" title={ui.selected ? 'We couldn’t load the poll' : 'We couldn’t load the polls'}
          text={ui.error} onAction={ui.refresh} />
      : ui.error && (ui.denied || (!ui.editing && !ui.selected)) && <div role="alert" className="poll-error">{ui.error}
        {!ui.denied && !ui.editing && <button onClick={ui.refresh} disabled={ui.busy}>Try again</button>}
      </div>}
    <div role="status">{ui.busy ? ui.editing ? 'Starting your poll…' : 'Updating poll…' : ''}</div>
    {ui.loading && !ui.error && !ui.editing && (ui.selected ? !poll : !ui.items.length)
      && <StateView state="loading" title={ui.selected ? 'Loading the poll' : 'Loading polls'} />}
    {!ui.denied && (ui.editing ? <Dialog title="New poll" onClose={() => { if (!ui.busy) ui.edit(false); }}>
      {ui.error && <p role="alert" className="poll-error">{ui.error}</p>}
      <form className="poll-form" onSubmit={event => { event.preventDefault(); ui.submit(); }} noValidate>
        <label>Question<input maxLength={200} value={ui.draft.question} disabled={ui.busy}
          onChange={event => ui.change('question', event.target.value)} /></label>
        {ui.draft.options.map((option, index) => <div className="poll-option-field" key={index}>
          <label>Option {index + 1}<input maxLength={120} value={option} disabled={ui.busy}
            onChange={event => ui.change('options', ui.draft.options.map((value, i) => i === index ? event.target.value : value))} /></label>
          {ui.draft.options.length > 2 && <button type="button" disabled={ui.busy}
            onClick={() => ui.change('options', ui.draft.options.filter((_, i) => i !== index))}>Remove option {index + 1}</button>}
        </div>)}
        {ui.draft.options.length < 10 && <button type="button" disabled={ui.busy}
          onClick={() => ui.change('options', [...ui.draft.options, ''])}>Add option</button>}
        <label>Closing date<input type="date" value={ui.draft.date} disabled={ui.busy}
          onChange={event => ui.change('date', event.target.value)} /></label>
        <label>Closing time<input type="time" value={ui.draft.time} disabled={ui.busy}
          onChange={event => ui.change('time', event.target.value)} /></label>
        <small>Local time · {Intl.DateTimeFormat().resolvedOptions().timeZone}</small>
        <button type="submit" disabled={ui.busy}>Create poll</button>
      </form>
      <button type="button" className="poll-close" disabled={ui.busy} onClick={() => ui.edit(false)}>Close</button>
      </Dialog> : ui.selected ? <Dialog title={poll ? pollHeadline(poll) ? 'Result' : 'Poll' : 'Poll'}
        onClose={() => { if (!ui.busy) { setWinnerOpen(''); ui.back(); } }}>
      {poll && <div className="poll-detail">
        {ui.error && <p role="alert" className="poll-error">{ui.error}</p>}
        {pollHeadline(poll) && <p>{poll.question}</p>}
        <p className="poll-badge">{pollStatus(poll, ui.now)}</p>
        <p>Closes {new Date(poll.closesAt).toLocaleString()} · {poll.totalVotes} votes</p>
        <fieldset disabled={ui.busy}>
          <legend>{canVote(poll, ui.now) ? 'Cast or change your vote' : 'Results'}</legend>
          {poll.options.map(option => <div className="poll-result" key={option.id}>
            <span>{option.label} · {option.votes} votes{poll.myOptionId === option.id ? ' · Your vote' : ''}</span>
            {canVote(poll, ui.now) && <button type="button" aria-pressed={poll.myOptionId === option.id}
              disabled={poll.myOptionId === option.id} onClick={() => ui.vote(option.id)}>Vote for {option.label}</button>}
          </div>)}
        </fieldset>
        {poll.state !== 'closed' && <>
          <p>Only the creator or circle owner can close a poll while an active member.</p>
          {ui.confirming ? <Dialog title="Close this poll permanently?" onClose={() => ui.askClose(false)}><div className="poll-confirm">
            <p>Voting will end and results will become final.</p>
            <button ref={cancelClose} disabled={ui.busy} onClick={() => ui.askClose(false)}>Cancel</button>
            <button disabled={ui.busy} onClick={ui.close}>Confirm close</button>
          </div></Dialog> : canVote(poll, ui.now) && <button ref={closeButton} disabled={ui.busy} onClick={() => ui.askClose(true)}>Close poll</button>}
        </>}
        {winningOption(poll) && (winnerOpen === poll.id
          ? <WinnerEvent key={poll.id} props={props} poll={poll}
              close={() => setWinnerOpen('')} completed={() => completed(poll.id)} denied={ui.refresh} />
          : !completedPolls.has(poll.id) && <button disabled={ui.busy}
              onClick={() => setWinnerOpen(poll.id)}>Create event from winner</button>)}
        {!props.readOnly && (poll.result === 'tie' || poll.result === 'no_votes') && poll.state === 'closed' &&
          <button disabled={ui.busy} onClick={() => ui.again(poll)}>{poll.result === 'tie' ? 'Vote again' : 'Ask again'}</button>}
        <button disabled={ui.busy} onClick={ui.refresh}>Refresh results</button>
      </div>}
      <button type="button" className="poll-close" disabled={ui.busy} onClick={() => { setWinnerOpen(''); ui.back(); }}>Back to polls</button>
      </Dialog> : <>
        {empty && <StateView
          state="empty"
          title="No polls yet"
          text="Ask a question and let the circle decide."
          action="New poll"
          onAction={props.readOnly ? undefined : () => ui.edit(true)}
        />}
        <div className="poll-grid">{open.map(row)}{closed.map(row)}</div>
        {ui.hasMore && <button disabled={ui.loading || ui.busy} onClick={ui.more}>Load more polls</button>}
      </>)}
  </section>;
}
