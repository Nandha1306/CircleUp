import { describe, expect, it } from 'vitest';
import { selectMobileHost } from '../apps/mobile/features/hostSelection';
import { backAction, subscribeBack } from '../apps/mobile/features/auth/backPolicy';

describe('mobile host selection', () => {
  it('keeps alternate hosts behind development mode', () => {
    expect(selectMobileHost(false, '1', '1')).toBe('gateway-app');
    expect(selectMobileHost(true, '1', '1')).toBe('realtime-member');
    expect(selectMobileHost(true, undefined, '1')).toBe('groups-demo');
    expect(selectMobileHost(true, undefined, undefined)).toBe('gateway-app');
  });
});

describe('Android back route outcomes', () => {
  it('returns from a group tab to overview, then overview to circles', () => {
    expect(backAction('group-tab')).toBe('overview');
    expect(backAction('group-overview')).toBe('circles');
  });

  it('runs the community exit callback and unregisters the listener', () => {
    let callback: (() => boolean) | undefined;
    let removed = false;
    let cleared = false;
    let refreshed = false;
    const subscription = subscribeBack(listener => {
      callback = listener;
      return { remove: () => { removed = true; } };
    }, backAction('community'), { circles: () => { cleared = true; refreshed = true; } });
    expect(callback?.()).toBe(true);
    expect(cleared && refreshed).toBe(true);
    subscription?.remove();
    expect(removed).toBe(true);
  });

  it('edits idle OTP, consumes busy OTP without editing, and leaves root email unhandled', () => {
    expect(backAction('code')).toBe('edit-email');
    let edits = 0;
    let callback: (() => boolean) | undefined;
    subscribeBack(listener => { callback = listener; return { remove() {} }; }, backAction('code', true), {
      'edit-email': () => { edits++; },
    });
    expect(callback?.()).toBe(true);
    expect(edits).toBe(0);
    let registered = false;
    subscribeBack(() => { registered = true; return { remove() {} }; }, backAction('email'), {});
    expect(registered).toBe(false);
    expect(backAction('waiting')).toBe('default');
  });

  it('uses the selected group owner to handle tabs then overview', () => {
    let callback: (() => boolean) | undefined;
    const actions: string[] = [];
    const tab = subscribeBack(listener => { callback = listener; return { remove() {} }; }, backAction('group-tab'), {
      overview: () => actions.push('overview'),
    });
    expect(callback?.()).toBe(true);
    tab?.remove();
    const overview = subscribeBack(listener => { callback = listener; return { remove() {} }; }, backAction('group-overview'), {
      circles: () => actions.push('circles'),
    });
    expect(callback?.()).toBe(true);
    overview?.remove();
    expect(actions).toEqual(['overview', 'circles']);
  });
});
