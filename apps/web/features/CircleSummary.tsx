import { useEffect, useMemo, useState } from 'react';
import { createEventApi, type Choice, type EventItem } from '../../../packages/events-ui/api';
import { createExpenseApi } from '../../../packages/expenses-ui/api';
import { moneyLabel } from '../../../packages/expenses-ui/Expenses';
import type { MemberSessionAccess } from '../../../packages/member-ui/session';

const answers = [['yes', 'Going'], ['maybe', 'Maybe'], ['no', "Can't"]] as const;

/** The signed-in member's own position, as a short headline. */
export function moneyHeadline(currency: string, netMinor: string) {
  if (netMinor === '0') return 'You’re settled up';
  if (netMinor.startsWith('-')) return `You owe ${moneyLabel(currency, netMinor.slice(1))}`;

  return `You get back ${moneyLabel(currency, netMinor)}`;
}

/** Show an event's start in the reader's own words. */
const startLabel = (event: EventItem) => new Date(event.details.startsAt).toLocaleString(undefined, {
  weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
});

/** Circle home: the next event with a quick answer, and one summary per feature. */
export function CircleSummary({ groupId, session, open }: {
  groupId: string;
  session: MemberSessionAccess;
  open(tab: 'Map' | 'Money' | 'Photos' | 'Events'): void;
}) {
  const events = useMemo(() => createEventApi({ origin: '', groupId, session }), [groupId, session]);
  const [upcoming, setUpcoming] = useState<EventItem[]>([]);
  const [money, setMoney] = useState('Shared expenses');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    const expenses = createExpenseApi({
      origin: import.meta.env.VITE_EXPENSES_ORIGIN ?? '', groupId, session,
    });

    // shortcut: looks at one page of 20 events; page on if a circle ever plans more.
    events.list(undefined, abort.signal, 20).then(page => setUpcoming(page.items
      .filter(event => !event.cancelledAt && Date.parse(event.details.startsAt) > Date.now())
      .sort((a, b) => Date.parse(a.details.startsAt) - Date.parse(b.details.startsAt))),
    () => {});

    // A summary that cannot load keeps its plain title; the Money tab shows the error.
    expenses.balances(abort.signal).then(result => setMoney(moneyHeadline(
      result.currency,
      result.balances.find(row => row.userId === session.identity?.userId)?.netMinor ?? '0',
    )), () => {});

    return () => abort.abort();
  }, [events, groupId, session]);

  const [next, later] = upcoming;

  /** Save this member's answer to the next event. */
  async function answer(choice: Choice) {
    setBusy(true);
    setMessage('');

    try {
      const saved = await events.answer(next.id, choice);

      setUpcoming(items => items.map(item => item.id === saved.id ? saved : item));
      setMessage('Answer saved.');
    } catch {
      setMessage('Your answer was not saved. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const links = [
    ['Map', 'See who is sharing', 'Open the map'],
    ['Money', money, 'See who owes whom'],
    ['Photos', 'Shared album', 'Open the album'],
    ['Events', later ? later.details.title : 'Plans and polls', 'Say if you’re going'],
  ] as const;

  return <div className="circle-side">
    {next && <div className="next-event">
      <small>Next · {startLabel(next)}</small>
      <strong>{next.details.title}</strong>
      <span>{next.details.place}</span>
      <div>
        {answers.map(([choice, label]) => <button
          key={choice}
          type="button"
          disabled={busy}
          onClick={() => void answer(choice)}
        >
          {label} · {next.rsvpCounts[choice]}
        </button>)}
      </div>
      <span role="status">{message}</span>
    </div>}
    <ul className="circle-links">
      {links.map(([name, title, link]) => <li key={name}>
        <small>{name}</small>
        <strong>{title}</strong>
        <button type="button" onClick={() => open(name)}>{link}</button>
      </li>)}
    </ul>
  </div>;
}
