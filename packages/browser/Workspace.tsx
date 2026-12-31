import { createContext, useRef, useState, type ReactNode } from 'react';
import { WorkspaceHold } from '../member-ui/hold';
import './style.css';

/** Lets a page inside the workspace switch to another menu page. */
export type PollNavigationTarget = { groupId: string; pollId?: string; requestId: number };
export const WorkspacePollTarget = createContext<PollNavigationTarget | undefined>(undefined);
export const WorkspaceNavigation = createContext<((page: string, target?: Omit<PollNavigationTarget, 'requestId'>) => void) | null>(null);

/** Tells a page whether it is the one on screen. Most pages stay mounted while hidden. */
export const WorkspacePageVisible = createContext(true);

export type Pages = Record<string, ReactNode>;

type Props = {
  pages: Pages;
  actions?: ReactNode;
  retainGroups?: boolean;
  initial?: string;
  labels?: Record<string, string>;
  /** Unread counts shown beside a menu label. */
  unread?: Record<string, number>;
  /** Menu pages that show the same screen as another, e.g. `{ Location: 'Groups' }`. */
  sameAs?: Record<string, string>;
};

// Retain form drafts across tabs, but unmount member Groups, Albums, Family and Classes
// when leaving, so polling and protected requests stop and each visit loads fresh data.
// The admin Dashboard also unmounts, even with retainGroups: old totals must not stay on screen.
export function Workspace({ pages, actions, retainGroups, initial, labels, unread, sameAs }: Props) {
  const names = Object.keys(pages);
  const [active, select] = useState(initial && names.includes(initial) ? initial : names[0]);
  const [pollTarget, setPollTarget] = useState<PollNavigationTarget>();
  const [requestId, setRequestId] = useState(0);
  // What each page is busy with, so it can be kept running and shown to the member.
  const [held, setHeld] = useState<{ page: string; reason: string }[]>([]);
  const holders = useRef(new Map<string, (reason: string) => () => void>());
  /** The mounted screen behind a menu page; pages that share one keep a single copy of it. */
  const screen = (page: string) => sameAs?.[page] ?? page;

  /** One stable function per page; a new one on each render would restart the hold forever. */
  const holderFor = (page: string) => {
    let holder = holders.current.get(page);

    if (!holder) {
      holder = reason => {
        const entry = { page, reason };
        setHeld(current => [...current, entry]);

        return () => setHeld(current => current.filter(item => item !== entry));
      };
      holders.current.set(page, holder);
    }

    return holder;
  };

  return <WorkspacePollTarget.Provider value={pollTarget}><WorkspaceNavigation.Provider value={(page, target) => {
      if (!names.includes(page)) return;
      select(page);
      if (page === 'Groups' && target) {
        const next = requestId + 1;
        setRequestId(next);
        setPollTarget({ ...target, requestId: next });
      } else setPollTarget(undefined);
    }}>
    <nav aria-label="Workspace">
      {names.map(name => <button
        key={name}
        type="button"
        aria-pressed={name === active}
        aria-describedby={unread?.[name] ? 'unread-' + name : undefined}
        onClick={() => { select(name); setPollTarget(undefined); }}
      >
        {labels?.[name] ?? name}
        {/* Read out as the button's description, so its name stays the same. */}
        {unread?.[name] ? <span id={'unread-' + name} aria-hidden="true" className="workspace-unread">
          {unread[name]} unread
        </span> : null}
      </button>)}
      {actions}
    </nav>
    {held.filter(item => item.page !== screen(active)).map((item, index) => <p
      key={item.page + index}
      className="workspace-live"
      role="status"
    >
      {item.reason}{' '}
      <button type="button" onClick={() => select(item.page)}>Go to it</button>
    </p>)}
    {names.filter(name => screen(name) === name).map(name => {
      const visible = screen(active) === name;
      const shown = visible ? active : name;
      const unmounts = name === 'Dashboard' ||
        !retainGroups && ['Groups', 'Location', 'Albums', 'Family', 'Classes'].includes(name);

      // A page with a live call or share stays, hidden, so leaving it does not end either one.
      if (unmounts && !visible && !held.some(item => item.page === name)) {
        return null;
      }

      return <section key={name} hidden={!visible} aria-label={shown}>
        <h1>{labels?.[shown] ?? shown}</h1>
        <WorkspaceHold.Provider value={holderFor(name)}>
          <WorkspacePageVisible.Provider value={visible}>
            {pages[shown]}
          </WorkspacePageVisible.Provider>
        </WorkspaceHold.Provider>
      </section>;
    })}
  </WorkspaceNavigation.Provider></WorkspacePollTarget.Provider>;
}

/** Read the invitation token from a /join link and remove it from the address bar. */
// Only the join route owns the invitation fragment. Remove it before mounting
// any screen, including sign-in. Ordinary links keep their own anchors.
export function takeInvite(url: URL, replace: () => void) {
  if (url.pathname !== '/join' || !url.hash.slice(1)) return '';
  replace();
  return url.hash.slice(1);
}
