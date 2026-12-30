import React, { useEffect, useRef, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import type { LoginController } from '../auth/controller';
import { callPageCoversApps, openCallPageSettings } from '../calls/incoming-call';
import { refreshRingingCalls } from '../../../../packages/calls-ui/ringer';
import { isFreshCallNotification } from './call-notification';
import { readMemberIdentity } from '../../../../packages/member-ui/session';
import { colours, Pill } from '../shell/phoneUi';

const deviceKey = (token: string) => 'circleup-phone-notification-device.' + readMemberIdentity(token).userId;
/** Each holds the sign-in that last answered its question, so each sign-in is asked once. */
const answerKeys = {
  notices: 'circleup-phone-notification-answer',
  cover: 'circleup-call-page-answer',
};
type Question = keyof typeof answerKeys;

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

const coverHelp = 'While you use another app, and on some locked phones, Android shows a call only as a small notice. '
  + 'Allow CircleUp to "Display over other apps" to get the whole page with Answer and Decline.';

/** This is an ownership-scoped row identifier, never a credential. Sign-in and token uniqueness protect the row. */
const newDeviceId = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
  const value = Math.floor(Math.random() * 16);
  return (character === 'x' ? value : (value & 3) | 8).toString(16);
});

/** Explicit opt-in; registration credentials are removed before session revocation. */
export function PhoneNotifications({ controller, baseUrl, openInbox, visible = true, home = false }: {
  controller: LoginController;
  baseUrl: string;
  openInbox(): void;
  visible?: boolean;
  /** The list of circles is on screen: the only place where the question may appear. */
  home?: boolean;
}) {
  const [message, say] = useState('Turn on phone notifications to hear calls and news when the app is closed.');
  const [busy, setBusy] = useState(false);
  const [asking, ask] = useState<Question>();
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

  /** Send this phone's current address for notices. The server gives the phone to the member who sends it last. */
  async function register(id: string) {
    const device = await Notifications.getDevicePushTokenAsync();
    // iOS requires its own APNs provider adapter; never register an APNs
    // token with the FCM sender as if it were a Firebase registration token.
    await request('PUT', id, { platform: 'android', token: String(device.data) });
    registered.current = id;
  }

  /** Do not ask again until the next sign-in. */
  async function answered(question: Question) {
    ask(undefined);
    await SecureStore.setItemAsync(answerKeys[question], readMemberIdentity(await controller.accessToken()).sessionId);
  }

  /** Ask, unless this sign-in has answered already. */
  async function askOnce(question: Question) {
    const answer = await SecureStore.getItemAsync(answerKeys[question]);
    const { sessionId } = readMemberIdentity(await controller.accessToken());
    if (mounted.current && controller.sessionEpoch === epoch && answer !== sessionId) ask(question);
  }

  /** "Not now" means no notices on this phone, also not those of a member who used it before and never signed out. */
  async function decline() {
    await answered('notices');
    await register(await SecureStore.getItemAsync(deviceKey(await controller.accessToken())) ?? newDeviceId());
    await unregister();
  }

  /** Renew a phone where this member turned notices on before, or find out whether to ask. */
  async function start() {
    const token = await controller.accessToken();
    const id = await SecureStore.getItemAsync(deviceKey(token));
    if (id && (await Notifications.getPermissionsAsync()).granted) {
      // Another member may have used the phone since then, or Android may have changed its address.
      await register(id);
      if (mounted.current) say('Phone notifications are on.');
      if (!callPageCoversApps()) await askOnce('cover');
      return;
    }
    await askOnce('notices');
  }

  useEffect(() => {
    mounted.current = true;
    const cleanup = controller.onBeforeLogout(unregister);
    // Channel creation does not ask for permission or register a device.
    if (Platform.OS === 'android') {
      void createCallChannel().catch(() => {});
      void start().catch(() => {});
    }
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
    return () => { mounted.current = false; cleanup(); responses.remove(); };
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
      const key = deviceKey(await controller.accessToken());
      const id = await SecureStore.getItemAsync(key) ?? newDeviceId();
      await register(id);
      await SecureStore.setItemAsync(key, id);
      if (mounted.current) { ask(callPageCoversApps() ? undefined : 'cover'); say('Phone notifications are on.'); }
    } catch { if (mounted.current) say('Phone notifications could not be turned on. Check your connection and try again.'); }
    finally { if (mounted.current) setBusy(false); }
  }

  if (!visible) {
    if (!home || !asking) return null;
    const card = { gap: 12, padding: 20, borderRadius: 24, borderWidth: 1, borderColor: colours.border };
    if (asking === 'cover') return <View style={card}>
      <Text accessibilityRole="header" style={{ color: colours.navy, fontSize: 20, fontWeight: '700' }}>
        Show the call page over other apps?
      </Text>
      <Text style={{ color: colours.muted }}>{coverHelp}</Text>
      <Pill label="Open phone settings" press={() => {
        openCallPageSettings();
        void answered('cover').catch(() => {});
      }} />
      <Pill tone="grey" label="Not now" press={() => void answered('cover').catch(() => {})} />
    </View>;

    return <View style={card}>
      <Text accessibilityRole="header" style={{ color: colours.navy, fontSize: 20, fontWeight: '700' }}>
        Get calls and notices on this phone?
      </Text>
      <Text accessibilityLiveRegion="polite" style={{ color: colours.muted }}>{message}</Text>
      <Pill label="Turn on" disabled={busy} press={() => void enable()} />
      <Pill tone="grey" label="Not now" disabled={busy} press={() => void decline().catch(() => {})} />
    </View>;
  }

  return <View style={{ gap: 12 }}>
    <Text accessibilityLiveRegion="polite" style={{ color: colours.muted }}>{message}</Text>
    <Pill label="Turn on phone notifications" disabled={busy} press={() => void enable()} />
    <Pill tone="grey" label="Turn off phone notifications" disabled={busy} press={() => {
      setBusy(true);
      void unregister().then(() => answered('notices')).then(() => say('Phone notifications are off.'))
        .catch(() => say('Could not confirm removal. Retry before signing out.'))
        .finally(() => setBusy(false));
    }} />
    {!callPageCoversApps() && <>
      <Text style={{ color: colours.muted }}>{coverHelp}</Text>
      <Pill tone="grey" label="Show the call page over other apps" press={openCallPageSettings} />
    </>}
  </View>;
}
