import { api } from '../../../../packages/browser/api';

/** Register this browser's existing push subscription with the server; false if there is none. */
export async function registerBrowser() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return false;
  const registration = await navigator.serviceWorker.getRegistration();
  const sub = await registration?.pushManager.getSubscription();
  const keys = sub?.toJSON().keys;

  if (!sub || !keys?.auth || !keys.p256dh) return false;

  // Reuse the installation ID. The service rejects reassignment across accounts.
  const id = localStorage.getItem('circleup.push.device') || crypto.randomUUID();

  localStorage.setItem('circleup.push.device', id);

  await api('/notifications/devices/' + encodeURIComponent(id), 'PUT', {
    platform: 'web',
    webPush: { endpoint: sub.endpoint, p256dh: keys.p256dh, auth: keys.auth },
  });

  return true;
}
