import { beforeEach, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({
  handler: undefined,
  presented: vi.fn(async () => []),
  dismiss: vi.fn(async () => {}),
  refresh: vi.fn(),
}));
vi.mock('../apps/mobile/node_modules/expo-notifications', () => ({
  setNotificationHandler: handler => { native.handler = handler; },
  getPresentedNotificationsAsync: native.presented,
  dismissNotificationAsync: native.dismiss,
}));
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
