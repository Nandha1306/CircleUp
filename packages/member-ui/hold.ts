import { createContext, useContext, useEffect } from 'react';

/**
 * A menu workspace provides this so a page doing something live, such as a call or a location
 * share, stays mounted while another page is shown. Apps without a menu provide nothing.
 */
export const WorkspaceHold = createContext<((reason: string) => () => void) | null>(null);

/** Keep the surrounding page running, and tell the member why, while `active` is true. */
export function useWorkspaceHold(active: boolean, reason: string): void {
  const hold = useContext(WorkspaceHold);

  useEffect(() => (active && hold ? hold(reason) : undefined), [active, hold, reason]);
}
