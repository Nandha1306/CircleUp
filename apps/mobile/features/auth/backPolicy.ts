/** The kind of screen the user is on when they press Back. */
export type BackRoute =
  'email' | 'code' | 'waiting' | 'circles' | 'community' | 'group-overview' | 'group-tab';

/** What Back should do there. */
export type BackAction = 'edit-email' | 'circles' | 'overview' | 'default' | 'ignore';
export type BackSubscription = { remove(): void };

/** Decide what the Android Back button does on each screen. */
export function backAction(route: BackRoute, busy = false): BackAction {
  if (route === 'code') return busy ? 'ignore' : 'edit-email';
  if (route === 'community') return 'circles';
  if (route === 'group-overview') return 'circles';
  if (route === 'group-tab') return 'overview';
  return 'default';
}

/** Listen for Back only when the app needs to handle it itself. */
export function subscribeBack(
  addListener: (listener: () => boolean) => BackSubscription,
  action: BackAction,
  handlers: Partial<Record<Exclude<BackAction, 'default' | 'ignore'>, () => void>>,
): BackSubscription | undefined {
  if (action === 'default') return undefined;

  return addListener(() => {
    if (action !== 'ignore') handlers[action]?.();
    return true;
  });
}
