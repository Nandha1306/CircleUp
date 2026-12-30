import { useContext, useEffect, useState } from 'react';
import { WorkspacePageVisible } from '../../../packages/browser/Workspace';
import { ChatOnScreen } from '../../../packages/chat-ui/visibility';

const inFront = () => typeof document === 'undefined' || document.visibilityState === 'visible';

/** True while the chat tab, its page and the browser tab are all in view. */
export function useChatShown(): boolean {
  const tab = useContext(ChatOnScreen);
  const page = useContext(WorkspacePageVisible);
  const [front, setFront] = useState(inFront);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const changed = () => setFront(inFront());

    document.addEventListener('visibilitychange', changed);
    changed();
    return () => document.removeEventListener('visibilitychange', changed);
  }, []);

  return tab && page && front;
}
