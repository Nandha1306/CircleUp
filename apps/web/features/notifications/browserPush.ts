import { api } from '../../../../packages/browser/api';

/** Can this browser show notices at all? */
const supported = () => 'serviceWorker' in navigator && 'PushManager' in window;

/** Ask permission, subscribe this browser and register it; returns the message to show. */
export async function startBrowserPush(): Promise<string> {
  if (!supported()) return 'This browser cannot show notifications.';
  // Ask first, while the button press still counts as the member's own action.
  if ((await Notification.requestPermission()) !== 'granted') {
    return 'Notifications are blocked. Allow them in your browser settings and try again.';
  }

  const { publicKey } = await api<{ publicKey: string | null }>('/notifications/push-key');
  if (!publicKey) return 'Browser notifications are not set up on this server yet.';

  // A subscription left by another member or an older server key must not be reused.
  await stopBrowserPush();
  await navigator.serviceWorker.register('/sw.js');
  const registration = await navigator.serviceWorker.ready;
  const sub = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: publicKey,
  });
  const keys = sub.toJSON().keys;

  try {
    await api('/notifications/devices/' + crypto.randomUUID(), 'PUT', {
      platform: 'web',
      webPush: { endpoint: sub.endpoint, p256dh: keys?.p256dh, auth: keys?.auth },
    });
  } catch (error) {
    await sub.unsubscribe();
    throw error;
  }

  return 'This browser will tell you about new notifications.';
}

/** Stop notices here. The server forgets this browser when the push service reports it gone. */
export async function stopBrowserPush(): Promise<void> {
  if (!supported()) return;
  const registration = await navigator.serviceWorker.getRegistration();
  await (await registration?.pushManager.getSubscription())?.unsubscribe();
}
