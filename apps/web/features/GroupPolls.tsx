import React, { useEffect, useRef } from 'react';
import { winningOption } from '../../../packages/events-ui/winner';
import { WinnerEvent } from './WinnerEvent';
import { canVote, pollStatus } from '../../../packages/polls-ui/model';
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
  return <section className="circle-polls" aria-label="Circle polls">
    <div className="poll-top">
      <div><div className="poll-circle">{props.groupName}</div>
        <h2 ref={heading} tabIndex={-1}>{ui.editing ? 'New poll' : poll?.question ?? 'Polls'}</h2>
      </div>
      {!ui.denied && <div className="poll-actions">
        {ui.editing ? <button onClick={() => ui.edit(false)} disabled={ui.busy}>Cancel</button>
          : ui.selected ? <button onClick={() => { setWinnerOpen(''); ui.back(); }} disabled={ui.busy}>Back to polls</button>
          : <><button onClick={ui.refresh} disabled={ui.loading || ui.busy}>Refresh polls</button>
            {!props.readOnly && <button onClick={() => ui.edit(true)} disabled={ui.busy}>New poll</button>}</>}
      </div>}
    </div>
    {ui.error && <div role="alert" className="poll-error">{ui.error}
      {!ui.denied && !ui.editing && <button onClick={ui.refresh} disabled={ui.busy}>Try again</button>}
    </div>}
    <div role="status">{ui.busy ? 'Updating poll…' : ui.loading ? 'Loading polls…' : ''}</div>
    {!ui.denied && (ui.editing ?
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
      </form> : ui.selected ? poll && <div className="poll-detail">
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
          {ui.confirming ? <div className="poll-confirm" role="group" aria-label="Confirm closing poll">
            <strong>Close this poll permanently?</strong>
            <p>Voting will end and results will become final.</p>
            <button ref={cancelClose} disabled={ui.busy} onClick={() => ui.askClose(false)}>Cancel</button>
            <button disabled={ui.busy} onClick={ui.close}>Confirm close</button>
          </div> : canVote(poll, ui.now) && <button ref={closeButton} disabled={ui.busy} onClick={() => ui.askClose(true)}>Close poll</button>}
        </>}
        {winningOption(poll) && (winnerOpen === poll.id
          ? <WinnerEvent key={poll.id} props={props} poll={poll}
              close={() => setWinnerOpen('')} completed={() => completed(poll.id)} denied={ui.refresh} />
          : !completedPolls.has(poll.id) && <button disabled={ui.busy}
              onClick={() => setWinnerOpen(poll.id)}>Create event from winner</button>)}
        <button disabled={ui.busy} onClick={ui.refresh}>Refresh results</button>
      </div> : <>
        {!ui.loading && !ui.error && !ui.items.length && <div className="poll-empty">No polls yet</div>}
        {ui.items.map(item => <button className="poll-row" key={item.id} disabled={ui.busy}
          onClick={() => ui.open(item.id)}><strong>{item.question}</strong>
          <span>{pollStatus(item, ui.now)} · {item.totalVotes} votes</span></button>)}
        {ui.hasMore && <button disabled={ui.loading || ui.busy} onClick={ui.more}>Load more polls</button>}
      </>)}
  </section>;
}
