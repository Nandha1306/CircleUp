import { useContext, useEffect, useRef } from 'react';
import { WorkspacePageVisible } from '../../../packages/browser/Workspace';

/** Load a page's data the first time it is on screen, not when the hidden page mounts. */
export function useFirstVisit(load: () => void) {
  const visible = useContext(WorkspacePageVisible);
  const done = useRef(false);

  useEffect(() => {
    if (!visible || done.current) return;
    done.current = true;
    load();
  }, [visible]);
}
