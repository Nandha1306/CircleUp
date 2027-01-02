import { TodayMapPreview } from './TodayMapPreview';
import type { Snapshot } from '../../../packages/location-ui/model';
import { useToday } from '../../../packages/groups-ui/useToday';
import type { MemberSessionAccess } from '../../../packages/member-ui/session';
import type { FeatureVisibility } from '../../../packages/groups-ui/feature-availability';
import { moneyLabel } from '../../../packages/expenses-ui/Expenses';

const answers = [['yes', 'Going'], ['maybe', 'Maybe'], ['no', "Can't"]] as const;

/** The signed-in member's own position, as a short headline. */
export function moneyHeadline(currency: string, netMinor: string) {
  if (netMinor === '0') return 'You’re settled up';
  if (netMinor.startsWith('-')) return `You owe ${moneyLabel(currency, netMinor.slice(1))}`;

  return `You get back ${moneyLabel(currency, netMinor)}`;
}

/** Today uses live event and balance responses; the landscape is decorative. */
export function CircleSummary({ groupId, session, open, availability, locationPreview, names = {} }: {
  groupId: string;
  session: MemberSessionAccess;
  open(tab: 'Map' | 'Money' | 'Photos' | 'Events' | 'Chat'): void;
  availability: FeatureVisibility;
  locationPreview?: Snapshot;
  names?: Record<string, string>;
}) {
  const today = useToday({ groupId, session, availability,
    expensesOrigin: import.meta.env.VITE_EXPENSES_ORIGIN ?? '',
    chatOrigin: import.meta.env.VITE_GROUPS_ORIGIN ?? '',
  });
  const next = today.upcoming[0];
  const balance = today.balances;
  const own = balance?.balances.find(row => row.userId === session.identity?.userId)?.netMinor ?? '0';
  const links = [
    ['Map', 'See who is sharing', 'Open the map'],
    ['Money', balance ? moneyHeadline(balance.currency, own) : 'Shared expenses', 'See who owes whom'],
    ['Photos', 'Shared album', 'Open the album'],
    ['Events', 'Upcoming plans', 'Say if you’re going'],
  ] as const;
  const featureForLink = { Map: 'location', Money: 'expenses', Photos: 'media', Events: 'events' } as const;

  return <div className="circle-side today-dashboard">
    {today.loading && <p role="status">Loading Today…</p>}
    {today.error && <div role="alert">{today.error} <button type="button" onClick={today.reload}>Try again</button></div>}
    {availability.events && !today.loading && <section className="today-event" aria-label="Next event">
      <div className="today-landscape">
        <small>Coming up</small>
        <h3>{next?.details.title ?? 'Make time for your circle'}</h3>
        <p>{next ? new Date(next.details.startsAt).toLocaleString(undefined, {
          weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
        }) : 'Your next plan starts here.'}</p>
        {next && <p>{next.details.place}</p>}
        <ol className="today-timeline" aria-label="Upcoming events">
          {today.upcoming.slice(0, 3).map(event => <li key={event.id}>
            <time dateTime={event.details.startsAt}>{new Date(event.details.startsAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</time>
            <span>{event.details.title}</span>
          </li>)}
        </ol>
      </div>
      <div className="today-rsvp">
        {next ? <>
          <p>{next.rsvpCounts.yes} going, {next.rsvpCounts.maybe} maybe</p>
          <div className="today-choices">
            {answers.map(([choice, label]) => <button key={choice} type="button" disabled={today.busy}
              onClick={() => void today.answer(choice)}>{label}</button>)}
          </div>
          <span role="status">{today.message}</span>
        </> : <button type="button" onClick={() => open('Events')}>Plan an event</button>}
      </div>
    </section>}
    {availability.location && locationPreview && !locationPreview.school && <TodayMapPreview snapshot={locationPreview} names={names} open={() => open('Map')} />}
    <ul className="circle-links today-links">
      {links.filter(([name]) => availability[featureForLink[name]]).map(([name, title, link]) => <li key={name}>
        <small>{name}</small>
        <strong>{title}</strong>
        <button type="button" onClick={() => open(name)}>{link}</button>
      </li>)}
    </ul>
    {availability.chat && <section className="today-chat" aria-label="Recent chat">
      <h3>Recent chat</h3>
      {today.chatError && <p role="status">{today.chatError}</p>}
      {today.chatLoading && <p role="status">Loading recent chat…</p>}
      {!today.chatLoading && !today.chatError && !today.recentChat.length && <p>No recent messages to show.</p>}
      {today.recentChat.map(message => <div key={message.id}>
        <strong>{message.senderId === session.identity?.userId ? 'You' : names[message.senderId] ?? 'Circle member'}</strong>
        <p>{message.body || (message.photoId ? 'Photo' : '')}</p>
        <time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleString()}</time>
      </div>)}
      <button type="button" onClick={() => open('Chat')}>Open chat</button>
    </section>}
  </div>;
}
