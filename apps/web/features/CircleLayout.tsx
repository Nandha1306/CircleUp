import { useContext, useEffect, useId, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Dialog, StateView } from '../../../packages/browser/ui';
import { WorkspacePageVisible, WorkspacePollTarget } from '../../../packages/browser/Workspace';
import type { CircleParts } from '../../../packages/groups-ui/Groups';
import { MemberAlbums } from './MemberAlbums';
import { CircleSummary } from './CircleSummary';
import { useCallRinging } from './CallRinging';
import { memberCount } from '../../../packages/groups-ui/member-count';
import { ChatOnScreen } from '../../../packages/chat-ui/visibility';
import { allFeaturesAvailable, type CircleFeature } from '../../../packages/groups-ui/feature-availability';

const tabs = ['Circle', 'Events', 'Chat', 'Polls', 'Photos', 'Money', 'Map', 'Members'] as const;
type Tab = (typeof tabs)[number] | 'Call';
const tabFeature: Partial<Record<Tab, CircleFeature>> = {
  Chat: 'chat', Map: 'location', Money: 'expenses', Photos: 'media', Polls: 'events', Events: 'events', Call: 'calls',
};

/** Members placed around the yellow circle, as in the design. */
function Ring({ people, title, note }: { people: CircleParts['people']; title: string; note: string }) {
  return <div className="ring">
    <div className="ring-centre">
      <strong>{title}</strong>
      <span>{note}</span>
    </div>
    <ul>
      {people.map((person, index) => <li
        key={person.userId}
        style={{ '--turn': `${(index * 360) / people.length}deg` } as CSSProperties}
      >
        <span aria-hidden="true">{person.name.slice(0, 1)}</span>
        {person.self ? 'You' : person.name}
      </li>)}
    </ul>
  </div>;
}

/** The web circle screen: circles in the sidebar, one tab per feature. */
export function CircleLayout(parts: CircleParts) {
  const { groups, active, people, busy, loaded, open } = parts;
  const availability = parts.availability ?? allFeaturesAvailable;
  const idPrefix = useId().replace(/:/g, '');
  const visible = useContext(WorkspacePageVisible);
  const [tab, setTab] = useState<Tab>('Circle');
  const [adding, setAdding] = useState(false);
  const [allCircles, setAllCircles] = useState(!active);
  const [memberPanel, setMemberPanel] = useState<'invite' | 'settings' | 'requests' | undefined>();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const shownTabs = tabs.filter(name => !tabFeature[name] || availability[tabFeature[name]!]);
  const showNew = adding || allCircles || !active;
  const ready = active?.status === 'active';
  const callControl = ready && availability.calls;
  const ringing = useCallRinging();
  const answering = ringing?.answering?.groupId === active?.id && ringing?.answering?.callId;
  const target = useContext(WorkspacePollTarget);
  const chatRequest = target && !target.pollId && target.groupId === active?.id ? target.requestId : undefined;

  useEffect(() => setSlot(document.getElementById('circle-list-slot')), []);

  useEffect(() => {
    setTab('Circle');
    setAdding(false);
    setAllCircles(!active);
    setMemberPanel(undefined);
  }, [active?.id]);

  useEffect(() => {
    const feature = tabFeature[tab];
    if (feature && !availability[feature]) setTab('Circle');
  }, [availability, tab]);

  // A chat notice opens its circle on the chat. Declared after the reset above so it wins.
  useEffect(() => {
    if (chatRequest && availability.chat) { setTab('Chat'); setAllCircles(false); }
  }, [chatRequest, availability.chat]);

  // A call answered on the ringing bar is shown at once. Declared after the reset above so it wins.
  useEffect(() => {
    if (answering && availability.calls) { setTab('Call'); setAllCircles(false); }
  }, [answering, availability.calls]);

  /** Keep every panel mounted, so a call or location share survives a change of tab. */
  const panel = (name: Tab, content: React.ReactNode) => <div
    className={'circle-panel tab-' + name.toLowerCase()}
    id={idPrefix + '-panel-' + name.toLowerCase()}
    role={name === 'Call' ? 'region' : 'tabpanel'}
    aria-labelledby={name === 'Call'
      ? callControl ? idPrefix + '-call-control' : undefined
      : idPrefix + '-tab-' + name.toLowerCase()}
    aria-label={name === 'Call' && !callControl ? 'Calls' : undefined}
    tabIndex={name === 'Call' ? undefined : 0}
    hidden={showNew || (
      tab !== name && !(name === 'Call' && parts.callActive && !availability.calls)
    )}
  >
    {content}
  </div>;

  function selectByKey(event: React.KeyboardEvent<HTMLButtonElement>, current: number) {
    let next: number | undefined;
    if (event.key === 'ArrowRight') next = (current + 1) % shownTabs.length;
    if (event.key === 'ArrowLeft') next = (current + shownTabs.length - 1) % shownTabs.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = shownTabs.length - 1;
    if (next === undefined) return;

    event.preventDefault();
    const name = shownTabs[next];
    setTab(name);
    requestAnimationFrame(() => document.getElementById(idPrefix + '-tab-' + name.toLowerCase())?.focus());
  }

  const list = <div className="circle-list" role="group" aria-label="Your circles">
    {groups.map(group => <button
      key={group.id}
      type="button"
      disabled={busy}
      aria-current={!showNew && group.id === active?.id ? 'true' : undefined}
      onClick={() => {
        setAdding(false);
        setAllCircles(false);
        open(group.id);
      }}
    >
      {group.name}
    </button>)}
    <button type="button" className="circle-all" aria-label="All circles" aria-current={allCircles ? 'page' : undefined} onClick={() => setAllCircles(true)}>All circles</button>
    <button type="button" className="circle-new" onClick={() => setAdding(true)}>New circle</button>
  </div>;

  return <>
    {slot && visible && createPortal(list, slot)}
    <div className="circle-status">{parts.status}</div>
    {parts.invitations}
    {(allCircles || !active) && <section className="all-circles" aria-label="Your circles">
      <div className="all-circles-heading"><h2>Your circles</h2>
        <button type="button" onClick={() => setAdding(true)}>New circle</button></div>
      {!loaded ? parts.loadError ? <StateView state="error" title="We couldn’t load your circles" text={parts.loadError} onAction={parts.retry} />
        : <p role="status">Loading your circles…</p> : groups.length === 0 ? <StateView state="empty"
        title="You are not in a circle yet" text="Create a circle or join using an invitation." action="New circle" onAction={() => setAdding(true)} />
        : <div className="all-circle-cards">{groups.map(group => <button key={group.id} type="button" disabled={busy}
          className="all-circle-card" onClick={() => { setAllCircles(false); open(group.id); }}>
          <strong>{group.name}</strong><span>{memberCount(group.memberCount)} · {{ active: 'Ready', forming: 'Invite more people', disabled: 'Turned off' }[group.status]}</span>
        </button>)}</div>}
      <details className="circle-join"><summary>Join with a link</summary>{parts.join}</details>
    </section>}
    {adding && <Dialog title="New circle" onClose={() => { if (!busy) setAdding(false); }}>
      <div className="circle-create">{parts.create}
        {parts.roster && <details><summary>Invite people from an email roster</summary>{parts.roster}</details>}
        <button type="button" disabled={busy} onClick={() => setAdding(false)}>Close</button>
      </div>
    </Dialog>}
    {active && !showNew && <header className="circle-head">
      <h2>{active.name}</h2>
      <div className="circle-tabs" role="tablist" aria-label="Circle sections">
        {shownTabs.map(name => <button
          key={name}
          id={idPrefix + '-tab-' + name.toLowerCase()}
          type="button"
          role="tab"
          aria-selected={tab === name}
          aria-controls={idPrefix + '-panel-' + name.toLowerCase()}
          tabIndex={tab === name || (tab === 'Call' && name === 'Circle') ? 0 : -1}
          onKeyDown={event => selectByKey(event, shownTabs.indexOf(name))}
          onClick={() => setTab(name)}
        >
          {name === 'Circle' ? 'Today' : name}
        </button>)}
      </div>
      {callControl && <button
        id={idPrefix + '-call-control'}
        type="button"
        className="circle-call"
        aria-controls={idPrefix + '-panel-call'}
        aria-expanded={tab === 'Call'}
        onClick={() => setTab('Call')}
      >Call</button>}
    </header>}
    {active && <>
      {!showNew && !ready && <p className="circle-note">
        This circle needs more members before the map, money, chat, events and calls open. Invite people under Members.
      </p>}
      {panel('Circle', <div className="circle-home">
        {!ready && <Ring people={people} title={active.name} note={memberCount(active.memberCount)} />}
        {ready && parts.session && !showNew && tab === 'Circle' && <CircleSummary
          groupId={active.id}
          session={parts.session}
          open={setTab}
          availability={availability}
          locationPreview={parts.locationPreview}
          names={Object.fromEntries(people.map(person => [person.userId, person.name]))}
        />}
      </div>)}
      {panel('Chat', <ChatOnScreen.Provider value={tab === 'Chat' && !showNew}>{parts.chat}</ChatOnScreen.Provider>)}
      {panel('Map', parts.map)}
      {panel('Money', parts.money)}
      {/* The album loads photos, so it is only mounted while it is on screen. */}
      {panel('Photos', tab === 'Photos' && <MemberAlbums groupId={active.id} />)}
      {panel('Polls', parts.polls)}
      {panel('Events', parts.events)}
      {panel('Members', <div className="circle-members">
        {memberPanel === 'settings' || memberPanel === 'requests' ? <section className="circle-settings" aria-label={memberPanel === 'settings' ? 'Circle settings' : 'Join requests'}>
          <button type="button" onClick={() => setMemberPanel(undefined)}>Back to members</button>
          <h3>{memberPanel === 'settings' ? 'Circle settings' : 'Join requests'}</h3>
          {memberPanel === 'settings' ? parts.ownerSettings : parts.joinRequests}
        </section> : <>
          <div className="member-roster-head"><h3>Members · {active.memberCount}</h3>
            <p>Invite people, review requests and manage your circle.</p></div>
          {parts.memberEntries === undefined ? <div className="member-roster-actions">{parts.members}</div> : <>
            <ul className="member-roster-list">{parts.memberEntries.map(person => <li key={person.userId}>
              <span className="member-roster-avatar" aria-hidden="true">{person.name.slice(0, 1)}</span>
              <span className="member-roster-identity"><strong>{person.self ? 'You' : person.name}</strong><small>{person.role}</small>{person.sharing && <small>Sharing location</small>}</span>
              <div className="member-entry-controls">{person.controls}</div>
            </li>)}</ul>
            {parts.memberTools && <section className="member-row-controls" aria-label="Member tools">{parts.memberTools}</section>}
            <div className="member-roster-actions">
              {parts.ownerSettings && <button type="button" onClick={() => setMemberPanel('settings')}>Settings</button>}
              {parts.joinRequests && <button type="button" onClick={() => setMemberPanel('requests')}>Join requests</button>}
              {parts.membershipActions}
              {parts.inviteControls && <button type="button" className="member-invite-trigger" onClick={() => setMemberPanel('invite')}>Invite</button>}
            </div>
          </>}
        </>}
        {parts.membershipConfirmation && <Dialog title="Confirm membership action" onClose={() => parts.dismissMembershipConfirmation?.()}>
          {parts.membershipConfirmation}
        </Dialog>}
        {memberPanel === 'invite' && <Dialog title="Invite people" onClose={() => setMemberPanel(undefined)}>
          <div className="circle-invite">{parts.inviteControls}
            <button type="button" className="member-dialog-close" onClick={() => setMemberPanel(undefined)}>Close</button>
          </div>
        </Dialog>}
      </div>)}
      {panel('Call', parts.calls)}
    </>}
  </>;
}
