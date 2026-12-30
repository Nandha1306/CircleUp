import { createContext } from 'react';

/** False while the chat stays mounted behind another tab, where nothing must count as read. */
export const ChatOnScreen = createContext(true);
