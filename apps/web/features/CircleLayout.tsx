import { useContext, useEffect, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { WorkspacePageVisible } from '../../../packages/browser/Workspace';
import type { CircleParts } from '../../../packages/groups-ui/Groups';
import { MemberAlbums } from './MemberAlbums';
import { CircleSummary } from './CircleSummary';
import { useCallRinging } from './CallRinging';
import { allFeaturesAvailable, type CircleFeature } from '../../../packages/groups-ui/feature-availability';

const tabs = ['Circle', 'Chat', 'Map', 'Money', 'Photos', 'Polls', 'Events', 'Members'] as const;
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
  const visible = useContext(WorkspacePageVisible);
  const [tab, setTab] = useState<Tab>('Circle');
  const [adding, setAdding] = useState(false);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const shownTabs = tabs.filter(name => !tabFeature[name] || availability[tabFeature[name]!]);
  const showNew = adding || !active;
  const ready = active?.status === 'active';
  const ringing = useCallRinging();
  const answering = ringing?.answering?.groupId === active?.id && ringing?.answering?.callId;

  useEffect(() => setSlot(document.getElementById('circle-list-slot')), []);

  // Open the first circle, so the page is never an empty frame.
  useEffect(() => {
    if (loaded && !active && !busy && groups.length) open(groups[0].id);
  }, [loaded, active?.id, groups.length]);

  useEffect(() => {
    setTab('Circle');
    setAdding(false);
  }, [active?.id]);

  useEffect(() => {
    const feature = tabFeature[tab];
    if (feature && !availability[feature]) setTab('Circle');
  }, [availability, tab]);

  // A call answered on the ringing bar is shown at once. Declared after the reset above so it wins.
  useEffect(() => {
    if (answering && availability.calls) setTab('Call');
  }, [answering, availability.calls]);

  /** Keep every panel mounted, so a call or location share survives a change of tab. */
  const panel = (name: Tab, content: React.ReactNode) => <div
    className={'circle-panel tab-' + name.toLowerCase()}
    hidden={showNew || (
      tab !== name && !(name === 'Call' && parts.callActive && !availability.calls)
    )}
  >
    {content}
  </div>;

  const list = <div className="circle-list" role="group" aria-label="Your circles">
    {groups.map(group => <button
      key={group.id}
      type="button"
      disabled={busy}
      aria-current={!showNew && group.id === active?.id ? 'true' : undefined}
      onClick={() => {
        setAdding(false);
        open(group.id);
      }}
    >
      {group.name}
    </button>)}
    <button type="button" className="circle-new" onClick={() => setAdding(true)}>New group</button>
  </div>;

  return <>
    {slot && visible && createPortal(list, slot)}
    <div className="circle-status">{parts.status}</div>
    {parts.invitations}
    {showNew && <div className="circle-panel">
      <h2>New group</h2>
      {parts.create}
      <h2>Join with a link</h2>
      {parts.join}
    </div>}
    {active && !showNew && <header className="circle-head">
      <h2>{active.name}</h2>
      <div className="circle-tabs" role="tablist" aria-label="Circle sections">
        {shownTabs.map(name => <button
          key={name}
          type="button"
          role="tab"
          aria-selected={tab === name}
          onClick={() => setTab(name)}
        >
          {name}
        </button>)}
      </div>
      {ready && availability.calls && <button type="button" className="circle-call" onClick={() => setTab('Call')}>Start call</button>}
    </header>}
    {active && <>
      {!showNew && !ready && <p className="circle-note">
        This circle needs more members before the map, money, chat, events and calls open. Invite people under Members.
      </p>}
      {panel('Circle', <div className="circle-home">
        <Ring people={people} title={active.name} note={`${active.memberCount} members`} />
        {ready && parts.session && !showNew && tab === 'Circle' && <CircleSummary
          groupId={active.id}
          session={parts.session}
          open={setTab}
          availability={availability}
        />}
      </div>)}
      {panel('Chat', parts.chat)}
      {panel('Map', parts.map)}
      {panel('Money', parts.money)}
      {/* The album loads photos, so it is only mounted while it is on screen. */}
      {panel('Photos', tab === 'Photos' && <MemberAlbums groupId={active.id} />)}
      {panel('Polls', parts.polls)}
      {panel('Events', parts.events)}
      {panel('Members', <div className="circle-members">
        <Ring people={people} title={`${active.memberCount}`} note="members" />
        <div>{parts.members}</div>
      </div>)}
      {panel('Call', parts.calls)}
    </>}
  </>;
}
