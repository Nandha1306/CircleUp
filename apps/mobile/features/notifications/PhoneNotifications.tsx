import React, { useEffect, useRef, useState } from 'react';
import { AppState, Platform, Text, View } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import type { LoginController } from '../auth/controller';
import { refreshRingingCalls } from '../../../../packages/calls-ui/ringer';
import { isFreshCallNotification } from './call-notification';
import { readMemberIdentity } from '../../../../packages/member-ui/session';
import { colours, Pill } from '../shell/phoneUi';

const deviceKey = (token: string) => 'circleup-phone-notification-device.' + readMemberIdentity(token).userId;

/**
 * Rings and vibrates for 60 seconds, as long as the call itself rings, at the phone's ringtone volume.
 * Android never changes the sound of an existing channel, so a new sound needs a new channel name.
 */
async function createCallChannel() {
  await Notifications.setNotificationChannelAsync('circleup-ringing', {
    name: 'CircleUp calls',
    importance: Notifications.AndroidImportance.MAX,
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
    sound: 'call_ring.wav',
    audioAttributes: { usage: Notifications.AndroidAudioUsage.NOTIFICATION_RINGTONE },
    // Pairs of silence and vibration in milliseconds.
    vibrationPattern: Array.from({ length: 60 }, () => 1000),
  });
  // The first version only made one short sound.
  await Notifications.deleteNotificationChannelAsync('circleup-calls');
}

/** Remove the ringing notice once the app is open, because the app then rings by itself. */
async function clearRingingNotice() {
  for (const { request } of await Notifications.getPresentedNotificationsAsync()) {
    // "Missed call" takes the same place on the phone, and stays until the member has seen it.
    if (request.identifier.includes('tag=circleup-call') && request.content.title !== 'Missed call') {
      await Notifications.dismissNotificationAsync(request.identifier);
    }
  }
}

/** Explicit opt-in; registration credentials are removed before session revocation. */
export function PhoneNotifications({ controller, baseUrl, openInbox, visible = true }: {
  controller: LoginController;
  baseUrl: string;
  openInbox(): void;
  visible?: boolean;
}) {
  const [message, say] = useState('Phone notification registration is optional.');
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  const registered = useRef<string | undefined>(undefined);
  const epoch = controller.sessionEpoch;

  async function request(method: 'PUT' | 'DELETE', id: string, body?: object, logoutToken?: string) {
    const token = logoutToken ?? await controller.accessToken();
    if (!logoutToken && controller.sessionEpoch !== epoch) throw new Error('Session changed');
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 10000);
    try {
    const response = await fetch(baseUrl.replace(/\/$/, '') + '/notifications/devices/' + id, {
      signal: abort.signal,
      method, headers: { Authorization: 'Bearer ' + token,
        'Idempotency-Key': id,
        ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) throw new Error('Device registration unavailable');
    } finally { clearTimeout(timer); }
  }

  async function unregister(logoutToken?: string) {
    const token = logoutToken ?? await controller.accessToken();
    const key = deviceKey(token);
    const id = registered.current ?? await SecureStore.getItemAsync(key);
    if (!id) return;
    await request('DELETE', id, undefined, token);
    registered.current = undefined;
    if (await SecureStore.getItemAsync(key) === id) await SecureStore.deleteItemAsync(key);
  }

  useEffect(() => {
    mounted.current = true;
    const cleanup = controller.onBeforeLogout(unregister);
    // Channel creation does not ask for permission or register a device.
    if (Platform.OS === 'android') void createCallChannel().catch(() => {});
    const responses = Notifications.addNotificationResponseReceivedListener(response => {
      if (controller.sessionEpoch === epoch && isFreshCallNotification(response.notification.request.content.data)) {
        refreshRingingCalls();
      }
      if (response.notification.request.content.data?.kind === 'inbox' && controller.sessionEpoch === epoch) {
        openInbox();
      }
    });
    // Cold-start taps contain no authorization or group routing data. The
    // current account loads its own inbox using its authenticated API.
    void Notifications.getLastNotificationResponseAsync().then(response => {
      if (mounted.current && controller.sessionEpoch === epoch && isFreshCallNotification(response?.notification.request.content.data)) {
        refreshRingingCalls();
        void Notifications.clearLastNotificationResponseAsync();
      }
      if (mounted.current && controller.sessionEpoch === epoch && response?.notification.request.content.data?.kind === 'inbox') {
        openInbox();
        void Notifications.clearLastNotificationResponseAsync();
      }
    }).catch(() => {});
    const opened = AppState.addEventListener('change', state => {
      if (state === 'active') void clearRingingNotice().catch(() => {});
    });
    void clearRingingNotice().catch(() => {});
    return () => { mounted.current = false; cleanup(); responses.remove(); opened.remove(); };
  }, [controller, epoch, baseUrl, openInbox]);

  async function enable() {
    if (Platform.OS !== 'android') { say('Phone push setup is currently available for Android only.'); return; }
    setBusy(true);
    try {
      if (Platform.OS === 'android') await Notifications.setNotificationChannelAsync('circleup-inbox', {
        name: 'CircleUp inbox', importance: Notifications.AndroidImportance.DEFAULT,
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
      });
      await createCallChannel();
      const permission = await Notifications.requestPermissionsAsync();
      if (!permission.granted) { say('Notification permission was denied.'); return; }
      const device = await Notifications.getDevicePushTokenAsync();
      // iOS requires its own APNs provider adapter; never register an APNs
      // token with the FCM sender as if it were a Firebase registration token.
      const key = deviceKey(await controller.accessToken());
      let id = await SecureStore.getItemAsync(key);
      if (!id) {
        // This is an ownership-scoped row identifier, never a credential.
        // API authentication and token uniqueness supply the security boundary.
        id = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
          const value = Math.floor(Math.random() * 16);
          return (character === 'x' ? value : (value & 3) | 8).toString(16);
        });
      }
      await request('PUT', id, { platform: 'android', token: String(device.data) });
      registered.current = id;
      await SecureStore.setItemAsync(key, id);
      if (mounted.current) say('This phone is registered. Delivery requires configured Firebase service.');
    } catch { if (mounted.current) say('Phone notifications are unavailable. Check app and Firebase setup.'); }
    finally { if (mounted.current) setBusy(false); }
  }

  if (!visible) return null;

  return <View style={{ gap: 12 }}>
    <Text accessibilityLiveRegion="polite" style={{ color: colours.muted }}>{message}</Text>
    <Pill label="Turn on phone notifications" disabled={busy} press={() => void enable()} />
    <Pill tone="grey" label="Turn off phone notifications" disabled={busy} press={() => {
      setBusy(true);
      void unregister().then(() => say('Phone notifications are off.'))
        .catch(() => say('Could not confirm removal. Retry before signing out.'))
        .finally(() => setBusy(false));
    }} />
  </View>;
}
