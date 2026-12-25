import { createContext, useState, type ReactNode } from 'react';
import './style.css';

/** Lets a page inside the workspace switch to another menu page. */
export const WorkspaceNavigation = createContext<((page: string) => void) | null>(null);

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
export function Workspace({ pages, actions, retainGroups, initial, labels }: Props) {
  const names = Object.keys(pages);
  const [active, select] = useState(initial && names.includes(initial) ? initial : names[0]);

  return <WorkspaceNavigation.Provider
    value={page => {
      if (names.includes(page)) select(page);
    }}
  >
    <nav aria-label="Workspace">
      {names.map(name => <button
        key={name}
        type="button"
        aria-pressed={name === active}
        onClick={() => select(name)}
      >
        {labels?.[name] ?? name}
      </button>)}
      {actions}
    </nav>
    {names.map(name => {
      if (!retainGroups && ['Groups', 'Location', 'Albums', 'Family', 'Classes'].includes(name) && active !== name) {
        return null;
      }

      return <section key={name} hidden={active !== name} aria-label={name}>
        <h1>{labels?.[name] ?? name}</h1>
        {pages[name]}
      </section>;
    })}
  </WorkspaceNavigation.Provider>;
}

/** Read the invitation token from a /join link and remove it from the address bar. */
// Only the join route owns the invitation fragment. Remove it before mounting
// any screen, including sign-in. Ordinary links keep their own anchors.
export function takeInvite(url: URL, replace: () => void) {
  if (url.pathname !== '/join' || !url.hash.slice(1)) return '';
  replace();
  return url.hash.slice(1);
}
