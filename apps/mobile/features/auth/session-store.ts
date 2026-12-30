import * as SecureStore from 'expo-secure-store';
import type { SessionStore } from './controller';

const KEY = 'circleup-sign-in';

/**
 * Keep the sign-in after the app closes, encrypted by the phone's own key store.
 * Only the refresh token is saved. The server replaces it at every use, and ends the whole
 * sign-in when an old one is presented again.
 */
export const phoneSessionStore: SessionStore = {
  load: () => SecureStore.getItemAsync(KEY),
  save: token => SecureStore.setItemAsync(KEY, token, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  }),
  clear: () => SecureStore.deleteItemAsync(KEY),
};
