import { createContext, useState, type ReactNode } from 'react';
import './style.css';

/** Lets a page inside the workspace switch to another menu page. */
export type PollNavigationTarget = { groupId: string; pollId: string; requestId: number };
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
};

// Retain form drafts across tabs, but unmount member Groups, Albums, Family and Classes
// when leaving, so polling and protected requests stop and each visit loads fresh data.
// The admin Dashboard also unmounts, even with retainGroups: old totals must not stay on screen.
export function Workspace({ pages, actions, retainGroups, initial, labels }: Props) {
  const names = Object.keys(pages);
  const [active, select] = useState(initial && names.includes(initial) ? initial : names[0]);
  const [pollTarget, setPollTarget] = useState<PollNavigationTarget>();
  const [requestId, setRequestId] = useState(0);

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
        onClick={() => { select(name); setPollTarget(undefined); }}
      >
        {labels?.[name] ?? name}
      </button>)}
      {actions}
    </nav>
    {names.map(name => {
      const unmounts = name === 'Dashboard' ||
        !retainGroups && ['Groups', 'Location', 'Albums', 'Family', 'Classes'].includes(name);

      if (unmounts && active !== name) {
        return null;
      }

      return <section key={name} hidden={active !== name} aria-label={name}>
        <h1>{labels?.[name] ?? name}</h1>
        <WorkspacePageVisible.Provider value={active === name}>
          {pages[name]}
        </WorkspacePageVisible.Provider>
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
