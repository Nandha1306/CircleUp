import { useContext, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { ChatOnScreen } from '../../../packages/chat-ui/visibility';

/** True while the chat tab is chosen and the app is in front. */
export function useChatShown(): boolean {
  const tab = useContext(ChatOnScreen);
  const [front, setFront] = useState(() => AppState.currentState === 'active');

  useEffect(() => {
    const listener = AppState.addEventListener('change', state => setFront(state === 'active'));
    setFront(AppState.currentState === 'active');

    return () => listener.remove();
  }, []);

  return tab && front;
}
