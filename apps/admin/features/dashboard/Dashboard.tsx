import { useContext, useEffect, useState } from 'react';
import { WorkspaceNavigation } from '../../../../packages/browser/Workspace';
import { api, feedback, HttpError } from '../../../../packages/browser/api';

type Total = { count: number } | { fewerThan: number };
type Totals = { scope: 'global' | 'regions'; totals: Record<string, Total> };
type CardInfo = { title: string; path: string; labels: Record<string, string>; note?: string };
type CardState =
  | { step: 'loading' }
  | { step: 'failed'; message: string }
  | { step: 'ready'; data: Totals; loadedAt: Date };

// One card for each service, so a stopped service cannot hide the other numbers.
const cards: CardInfo[] = [
  {
    title: 'Accounts',
    path: '/admin/totals/accounts',
    labels: { active: 'Active', suspended: 'Suspended' },
  },
  {
    title: 'Circles',
    path: '/admin/totals/groups',
    labels: { forming: 'Forming', active: 'Active', disabled: 'Disabled' },
  },
  {
    title: 'Reports',
    path: '/admin/totals/reports',
    labels: { open: 'Open' },
  },
  {
    title: 'Calls',
    path: '/admin/totals/calls',
    labels: { startedToday: 'Started today', activeNow: 'Active now' },
    note: 'Today starts at 00:00 UTC.',
  },
];

/** Accept only the numbers this card shows; a wrong answer must not look like a zero. */
function validTotals(value: unknown, names: string[]): value is Totals {
  const { scope, totals } = (value ?? {}) as Partial<Totals>;

  return (
    (scope === 'global' || scope === 'regions') &&
    names.every(name => {
      const total = totals?.[name] as { count?: unknown; fewerThan?: unknown } | undefined;

      return Number.isInteger(total?.count) || Number.isInteger(total?.fewerThan);
    })
  );
}

/** Turn a failure into a message for one card. */
function problem(error: unknown): string {
  if (error instanceof HttpError && error.status === 403) {
    return 'You do not have permission to see these numbers.';
  }

  if (error instanceof HttpError && error.status >= 500) {
    return 'This service is not available right now.';
  }

  return feedback(error);
}

/** One service's numbers, with its own loading, error and retry. */
function Card({ title, path, labels, note }: CardInfo) {
  const [state, setState] = useState<CardState>({ step: 'loading' });

  /** Ask the service for fresh numbers. */
  async function load() {
    setState({ step: 'loading' });

    try {
      const data = await api<unknown>(path);

      if (!validTotals(data, Object.keys(labels))) {
        setState({ step: 'failed', message: 'The service sent an unexpected answer.' });
        return;
      }

      setState({ step: 'ready', data, loadedAt: new Date() });
    } catch (error) {
      setState({ step: 'failed', message: problem(error) });
    }
  }

  // Load on every visit: Workspace unmounts this page when the admin leaves it.
  // While the page stays open, new loads come only from the button.
  useEffect(() => {
    void load();
  }, []);

  return (
    <article>
      <h2>{title}</h2>

      {state.step === 'ready' && (
        <>
          <dl>
            {Object.entries(labels).map(([name, label]) => {
              const total = state.data.totals[name];

              return (
                <div key={name}>
                  <dt>{label}</dt>
                  <dd>{'count' in total ? total.count : `Fewer than ${total.fewerThan}`}</dd>
                </div>
              );
            })}
          </dl>
          {note && <p>{note}</p>}
          <p>{state.data.scope === 'global' ? 'All regions.' : 'Your regions only.'}</p>
        </>
      )}

      <p role="status">
        {state.step === 'loading' && 'Loading…'}
        {state.step === 'failed' && state.message}
        {state.step === 'ready' && 'Loaded at ' + state.loadedAt.toLocaleTimeString() + '.'}
      </p>
      <button type="button" disabled={state.step === 'loading'} onClick={() => void load()}>
        {state.step === 'failed' ? 'Try again' : 'Refresh'}
      </button>
    </article>
  );
}

type Line = { id: string; text: string };

/** The fields read from a report or an audit entry. */
type Item = {
  id: string;
  status?: string;
  target?: { targetType: string; reason: string };
  action?: string;
  occurredAt?: string;
};

/** A short list read from one service, with a button to the page that handles it. */
function Latest({ title, path, page, empty, read }: {
  title: string;
  path: string;
  page: string;
  empty: string;
  read: (items: Item[]) => Line[];
}) {
  const [lines, setLines] = useState<Line[]>();
  const [message, setMessage] = useState('Loading…');
  const go = useContext(WorkspaceNavigation);

  /** Ask for the newest entries. */
  async function load() {
    setLines(undefined);
    setMessage('Loading…');

    try {
      const result = await api<{ items: Item[] }>(path);
      const found = read(result.items);
      setLines(found);
      setMessage(found.length ? '' : empty);
    } catch (error) {
      setMessage(problem(error));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  return (
    <article>
      <h2>{title}</h2>
      <p role="status">{message}</p>
      {lines && lines.length > 0 && <ul>{lines.map(line => <li key={line.id}>{line.text}</li>)}</ul>}
      {go && <button type="button" onClick={() => go(page)}>See all</button>}
      <button type="button" className="admin-soft" onClick={() => void load()}>Refresh</button>
    </article>
  );
}

/** The first admin page: totals from four services, then what is waiting and what changed. */
export function Dashboard() {
  return (
    <section className="admin-dashboard">
      <div className="admin-dashboard-stats">
      {cards.map(card => (
        <Card key={card.path} {...card} />
      ))}
      </div>
      <div className="admin-dashboard-latest">
      <Latest
        title="Needs an answer"
        path="/admin/reports"
        page="Reports"
        empty="No open reports."
        read={items => items
          .filter(report => report.status === 'open')
          .slice(0, 3)
          .map(report => ({ id: report.id, text: report.target!.targetType + ': ' + report.target!.reason }))}
      />
      <Latest
        title="Changed lately"
        path="/admin/audit"
        page="Audit history"
        empty="No changes yet."
        read={items => items
          .slice(0, 3)
          .map(entry => ({
            id: entry.id,
            text: entry.action + ' · ' + new Date(entry.occurredAt!).toLocaleString(),
          }))}
      />
      </div>
    </section>
  );
}
