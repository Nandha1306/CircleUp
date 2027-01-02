import { isValidElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// No React Native renderer exists here, so hooks run in a tiny runtime and the tree is read directly.
const hooks = vi.hoisted(() => ({
  slots: [],
  cursor: 0,
  cleanups: [],
}));
const phone = vi.hoisted(() => ({ vibrate: vi.fn(), cancel: vi.fn(), change: undefined, currentState: 'active' }));
const ringer = vi.hoisted(() => ({
  options: undefined,
  handle: vi.fn(),
  refresh: vi.fn(async () => {}),
  close: vi.fn(),
  start: vi.fn(),
}));
const stopNotice = vi.hoisted(() => vi.fn(async () => {}));
const decline = vi.hoisted(() => vi.fn(async () => {}));
const page = vi.hoisted(() => ({ choice: null, listener: undefined }));

/** The three hooks this component uses, over the real module for everything else. */
const reactMock = vi.hoisted(() => async importOriginal => {
  const actual = await importOriginal();
  const slot = initial => {
    const index = hooks.cursor++;
    hooks.slots[index] ??= { value: initial };

    return hooks.slots[index];
  };
  const mocked = {
    ...actual,
    useState: initial => {
      const held = slot(initial);

      return [held.value, next => (held.value = next)];
    },
    useRef: initial => slot({ current: initial }).value,
    useEffect: (effect, deps) => {
      const held = slot({ index: hooks.cursor }).value;
      if (held.deps?.every((value, index) => Object.is(value, deps[index]))) return;

      hooks.cleanups[held.index]?.();
      held.deps = deps;
      hooks.cleanups[held.index] = effect() ?? undefined;
    },
  };

  return { ...mocked, default: mocked };
});
vi.mock('react', reactMock);
vi.mock('../apps/mobile/node_modules/react', reactMock);
vi.mock('../apps/mobile/node_modules/react-native', () => ({
  StyleSheet: { create: styles => styles },
  Text: 'Text',
  View: 'View',
  Modal: 'Modal',
  Vibration: phone,
  AppState: {
    get currentState() { return phone.currentState; },
    addEventListener: (_event, listener) => {
      phone.change = listener;
      return { remove: () => { phone.change = undefined; } };
    },
  },
}));
vi.mock('../apps/mobile/features/notifications/ring-notice', () => ({ stopRingNotice: stopNotice }));
vi.mock('../apps/mobile/node_modules/expo', () => ({
  requireOptionalNativeModule: () => ({
    takeChoice: () => { const choice = page.choice; page.choice = null; return choice; },
    addListener: (_event, listener) => { page.listener = listener; return { remove: vi.fn() }; },
    stop: vi.fn(),
  }),
}));
vi.mock('../apps/mobile/MemberControls', () => ({ memberControls: { Button: 'Button' } }));
vi.mock('../apps/mobile/features/shell/member-session', () => ({
  controllerMemberSession: async () => ({
    identity: { userId: 'ben', sessionId: 's1' },
    access: async () => 'token',
  }),
}));
vi.mock('../packages/realtime-client/native', () => ({ createNativeClient: vi.fn() }));
vi.mock('../packages/calls-ui/api', () => ({ createCallApi: () => ({ decline }) }));
vi.mock('../packages/calls-ui/ringer', () => ({
  Ringer: class {
    constructor(options) {
      ringer.options = options;
    }
    start = ringer.start;
    handle = ringer.handle;
    refresh = ringer.refresh;
    close = ringer.close;
  },
}));

import { PhoneRinging } from '../apps/mobile/features/calls/PhoneRinging';

const incoming = calleeId => ({
  circle: { id: 'circle-1', name: 'Hikers', status: 'active' },
  call: { id: 'call-1', mode: 'audio', status: 'ringing', startedBy: 'ana', response: 'none',
    declinedCount: 0, expiresAt: '', ringsUntil: new Date(Date.now() + 60_000).toISOString(), ...(calleeId ? { calleeId } : {}) },
});

afterEach(() => {
  hooks.cleanups.forEach(cleanup => cleanup?.());
  hooks.slots = [];
  hooks.cleanups = [];
  phone.currentState = 'active';
  phone.change = undefined;
  page.choice = null;
  vi.clearAllMocks();
  decline.mockReset().mockResolvedValue(undefined);
  vi.useRealTimers();
});

describe('ringing on the phone', () => {
  /** Mount the banner for one signed-in member. */
  async function mount() {
    const answer = vi.fn();
    const controller = { sessionEpoch: 1 };

    /** Draw again and list every element, however deep. */
    function render() {
      hooks.cursor = 0;
      const found = [];
      const visit = node => {
        for (const item of [node].flat(4)) {
          if (!isValidElement(item)) continue;
          found.push(item);
          visit(item.props.children);
        }
      };
      visit(PhoneRinging({ controller, origin: 'https://gateway.example', answer }));

      return found;
    }

    render();
    await new Promise(resolve => setTimeout(resolve, 0));

    return {
      controller,
      render,
      answer,
      text: () => render().filter(item => item.type === 'Text').map(item => item.props.children).join(' | '),
      press: label => render().find(item => item.props.label === label).props.press(),
      change: next => {
        phone.currentState = next;
        phone.change(next);
        render();
      },
      ring: (calls, inCall = false) => {
        ringer.options.update(calls, inCall);
        render();
      },
      unmount: () => hooks.cleanups.forEach(cleanup => cleanup?.()),
    };
  }

  it('ends the ringing notice when the call stops ringing, not before', async () => {
    const view = await mount();
    const call = incoming();

    view.ring([call]);
    view.change('background');
    expect(ringer.refresh).not.toHaveBeenCalled();
    view.change('active');
    expect(ringer.refresh).toHaveBeenCalledOnce();
    expect(stopNotice).not.toHaveBeenCalled();

    view.ring([], true);
    expect(stopNotice).toHaveBeenCalledExactlyOnceWith(Date.parse(call.call.ringsUntil));
  });

  it('buzzes, answers with the right call and stops', async () => {
    const view = await mount();
    expect(ringer.start).toHaveBeenCalledOnce();
    expect(view.text()).toBe('');

    view.ring([incoming()]);
    expect(phone.vibrate).toHaveBeenCalledExactlyOnceWith(expect.any(Array), true);
    expect(view.text()).toBe('Hikers | Incoming call (audio)');

    view.press('Answer');
    expect(view.answer).toHaveBeenCalledWith({ groupId: 'circle-1', callId: 'call-1' });
    expect(ringer.handle).toHaveBeenCalledWith('call-1');

    view.ring([]);
    expect(phone.cancel).toHaveBeenCalledOnce();
  });

  describe('a choice made on the page over the lock screen', () => {
    const chosen = (call, answer) => ({ answer, ringsUntil: Date.parse(call.call.ringsUntil) + 40 });

    it('answers the same audio call, also when the press started the app', async () => {
      const call = incoming();
      page.choice = chosen(call, true);
      const view = await mount();
      expect(view.answer).not.toHaveBeenCalled();

      view.ring([call]);
      expect(view.answer).toHaveBeenCalledExactlyOnceWith({ groupId: 'circle-1', callId: 'call-1' });
      view.ring([{ ...call }]);
      expect(view.answer).toHaveBeenCalledOnce();
    });

    it('declines on the server while the app runs behind the page', async () => {
      const view = await mount();
      const call = incoming('ben');
      view.ring([call]);
      page.choice = chosen(call, false);
      page.listener();
      view.ring([call]);
      expect(ringer.refresh).toHaveBeenCalledOnce();
      expect(decline).toHaveBeenCalledExactlyOnceWith('call-1');
      expect(view.answer).not.toHaveBeenCalled();
    });

    it('consumes cold-start Decline after authenticated ringing loads, once, without joining', async () => {
      const call = incoming('ben');
      page.choice = chosen(call, false);
      const view = await mount();
      expect(decline).not.toHaveBeenCalled();
      view.ring([call]);
      await Promise.resolve();
      page.choice = chosen(call, false);
      page.listener();
      view.ring([call]);
      expect(decline).toHaveBeenCalledExactlyOnceWith('call-1');
      expect(view.answer).not.toHaveBeenCalled();
    });

    it('discards an expired cold-start Decline', async () => {
      const call = incoming('ben');
      call.call.ringsUntil = new Date(Date.now() - 1000).toISOString();
      page.choice = chosen(call, false);
      const view = await mount();
      view.ring([call]);
      expect(decline).not.toHaveBeenCalled();
      expect(view.answer).not.toHaveBeenCalled();
    });

    it('never carries a pending native Decline into a switched login', async () => {
      const call = incoming('ben');
      page.choice = chosen(call, false);
      const view = await mount();
      view.controller.sessionEpoch++;
      view.ring([call]);
      await Promise.resolve();
      view.ring([call]);
      expect(decline).not.toHaveBeenCalled();
      expect(view.answer).not.toHaveBeenCalled();
    });

    it('fails closed when private expiry metadata matches more than one current call', async () => {
      const call = incoming('ben');
      page.choice = chosen(call, false);
      const view = await mount();
      view.ring([call, { ...call, call: { ...call.call, id: 'different-call' } }]);
      expect(decline).not.toHaveBeenCalled();
      expect(view.answer).not.toHaveBeenCalled();
    });

    it('never answers another call', async () => {
      const old = incoming();
      old.call.ringsUntil = new Date(Date.now() + 20_000).toISOString();
      page.choice = chosen(old, true);
      const view = await mount();
      view.ring([incoming()]);
      expect(view.answer).not.toHaveBeenCalled();
      expect(view.text()).toContain('Incoming call');
    });

    it('leaves the camera of a video call to the member', async () => {
      const call = incoming();
      call.call.mode = 'video';
      page.choice = chosen(call, true);
      const view = await mount();
      view.ring([call]);
      expect(view.answer).not.toHaveBeenCalled();
      expect(view.text()).toContain('(video)');
    });
  });

  it('declines on the server without answering', async () => {
    const view = await mount();
    view.ring([incoming('ben')]);
    expect(view.text()).toContain('A member is calling only you (audio)');
    view.ring([{ ...incoming('ben'), caller: 'Ana' }]);
    expect(view.text()).toContain('Ana is calling only you (audio)');
    view.ring([{ ...incoming(), caller: 'Ana' }]);
    expect(view.text()).toContain('Ana is calling (audio)');
    view.ring([incoming('ben')]);
    view.press('Decline');
    expect(decline).toHaveBeenCalledWith('call-1');
    expect(view.answer).not.toHaveBeenCalled();
  });

  it('cancels vibration on background and stays quiet for expired calls on resume', async () => {
    const view = await mount();
    view.ring([incoming()]);
    expect(phone.vibrate).toHaveBeenCalledOnce();
    view.change('background');
    expect(phone.cancel).toHaveBeenCalled();
    view.ring([incoming()]);
    expect(phone.vibrate).toHaveBeenCalledOnce();
    const expired = incoming();
    expired.call.ringsUntil = new Date(Date.now() - 1000).toISOString();
    view.ring([expired]);
    view.change('active');
    expect(phone.vibrate).toHaveBeenCalledOnce();
    view.unmount();
    expect(phone.change).toBeUndefined();
  });

  it('starts vibration on resume only for a current incoming call', async () => {
    const view = await mount();
    view.change('inactive');
    view.ring([incoming()]);
    expect(phone.vibrate).not.toHaveBeenCalled();
    view.change('active');
    expect(phone.vibrate).toHaveBeenCalledOnce();
    view.unmount();
  });

  it('stays silent during another call and stops everything on sign-out', async () => {
    const view = await mount();
    view.ring([incoming()], true);
    expect(phone.vibrate).not.toHaveBeenCalled();
    expect(view.text()).toContain('Answering leaves your current call');

    view.ring([incoming()]);
    view.unmount();
    expect(phone.cancel).toHaveBeenCalled();
    expect(ringer.close).toHaveBeenCalledOnce();
  });
});
