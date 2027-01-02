import { readFileSync } from 'node:fs';
import { beforeEach, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({
  handler: undefined,
  presented: vi.fn(async () => []),
  dismiss: vi.fn(async () => {}),
  refresh: vi.fn(),
  stopPage: vi.fn(),
}));
vi.mock('../apps/mobile/node_modules/expo-notifications', () => ({
  setNotificationHandler: handler => { native.handler = handler; },
  getPresentedNotificationsAsync: native.presented,
  dismissNotificationAsync: native.dismiss,
}));
vi.mock('../apps/mobile/features/calls/incoming-call', () => ({ stopCallPage: native.stopPage }));
vi.mock('../packages/calls-ui/ringer', () => ({ refreshRingingCalls: native.refresh }));

import { stopRingNotice } from '../apps/mobile/features/notifications/ring-notice';

const notice = (identifier, title, data) => ({ request: { identifier, content: { title, data } } });
const shown = async data => (await native.handler.handleNotification(notice('x', 'CircleUp', data))).shouldShowBanner;

beforeEach(() => vi.clearAllMocks());

it('ends the ringing notice under both of its names and keeps the others', async () => {
  const closedApp = 'expo-notifications://foreign_notifications?tag=circleup-call&id=0';
  native.presented.mockResolvedValueOnce([
    notice(closedApp, 'CircleUp'),
    notice('circleup-call', 'CircleUp'),
    notice('expo-notifications://foreign_notifications?tag=circleup-inbox&id=0', 'CircleUp'),
  ]);

  await stopRingNotice(1000);
  expect(native.dismiss.mock.calls).toEqual([[closedApp], ['circleup-call']]);
  expect(native.stopPage).toHaveBeenCalledOnce();

  native.presented.mockResolvedValueOnce([notice('circleup-call', 'Missed call')]);
  await stopRingNotice(1000);
  expect(native.dismiss).toHaveBeenCalledTimes(2);
});

it('refuses a late notice of an answered call, but never a newer call or another notice', async () => {
  expect(await shown({ kind: 'call', expiresAt: '5000' })).toBe(true);
  // The call screen must not wait for the live connection.
  expect(native.refresh).toHaveBeenCalledOnce();

  await stopRingNotice(5000);
  expect(await shown({ kind: 'call', expiresAt: '5000' })).toBe(false);
  expect(native.refresh).toHaveBeenCalledOnce();
  expect(await shown({ kind: 'call', expiresAt: '9000' })).toBe(true);
  expect(await shown({ kind: 'call-missed' })).toBe(true);
  expect(await shown({ kind: 'inbox' })).toBe(true);
});

it('uses the same names on the server and on the Android call page', () => {
  const page = readFileSync('apps/mobile/modules/incoming-call/android/src/main/java/circleup/incomingcall/CallRing.kt', 'utf8');
  const server = readFileSync('services/notifications/src/phone-push.ts', 'utf8');
  const [, channel] = page.match(/CHANNEL = "(.+)"/);
  const [, tag] = page.match(/TAG = "(.+)"/);

  expect(server).toContain(`channel_id: '${channel}', tag: '${tag}'`);
});
