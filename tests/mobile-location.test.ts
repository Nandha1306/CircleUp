import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  locationStartErrorMessage,
  SharingController,
  type LocationBridge,
  type ShareApi,
  type Position,
} from '../apps/mobile/features/location/controller';
import {
  arrivalAlertDisclosure,
  arrivalAlertForSelection,
} from '../apps/mobile/features/location/arrival-consent';
import { locationGateway } from '../apps/mobile/features/location/transport';

const group = '00000000-0000-4000-8000-000000000003',
  share = '00000000-0000-4000-8000-000000000004',
  pin = '00000000-0000-4000-8000-000000000005';

describe('A06 local USB gateway boundary', () => {
  it('requires gateway mode, ready state, and the explicit development-only USB option', () => {
    const options = { development: true, usbTest: true };
    expect(locationGateway('gateway', 'https://localhost:18444/v1', '1', options)).toBe(
      'https://localhost:18444/v1',
    );
    expect(locationGateway('gateway', 'https://localhost:18444/v1', '0', options)).toBeUndefined();
    expect(locationGateway('mock', 'https://localhost:18444/v1', '1', options)).toBeUndefined();
    expect(locationGateway('gateway', 'https://localhost:18444/v1', '1')).toBeUndefined();
    expect(
      locationGateway('gateway', 'https://localhost:18444/v1', '1', {
        development: false,
        usbTest: true,
      }),
    ).toBeUndefined();
  });
});

describe('A06 location start error copy', () => {
  it('preserves known safe guidance and hides native/provider error text', () => {
    expect(locationStartErrorMessage(new Error('Location permission is required.'))).toBe(
      'Location permission is required.',
    );
    expect(locationStartErrorMessage(new Error('Sign in again before starting this share.'))).toBe(
      'Sign in again before starting this share.',
    );
    expect(locationStartErrorMessage(new Error('Stop the current share first.'))).toBe(
      'Stop the current share first.',
    );
    const generic = 'Sharing could not start. Keep CircleUp open until Sharing is on, then try again.';
    expect(locationStartErrorMessage(new Error('Native location provider details'))).toBe(generic);
    expect(locationStartErrorMessage('Unknown native error details')).toBe(generic);
  });
});

function setup(verified = true) {
  let now = Date.now(),
    emit!: (point: Position) => Promise<void>;

  const bridge: LocationBridge = {
    available: vi.fn(async () => true),
    permission: vi.fn(async () => true),
    requestPermission: vi.fn(async () => true),
    start: vi.fn(async (_background, onPoint) => {
      emit = onPoint;
    }),
    stop: vi.fn(async () => {}),
  };

  const api: ShareApi = {
    start: vi.fn(async () => ({ id: share, endsAt: new Date(now + 60000).toISOString() })),
    point: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
  };

  return {
    bridge,
    api,
    controller: new SharingController(bridge, api, verified, () => now),
    point: () => emit({ latitude: 10, longitude: 20, timestamp: now }),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

afterEach(() => vi.useRealTimers());

describe('A06 sharing safety boundary', () => {
  it('creates arrival consent only for an explicitly selected saved pin', () => {
    expect(arrivalAlertForSelection(false, pin)).toBeUndefined();
    expect(arrivalAlertForSelection(true, pin)).toEqual({ pinId: pin, consent: true });
    expect(() => arrivalAlertForSelection(true)).toThrow('Choose an active saved pin');
    expect(() => arrivalAlertForSelection(true, 'not-a-pin')).toThrow('Choose an active saved pin');
  });

  it('discloses the fixed destination and eligible in-app audience', () => {
    const disclosure = arrivalAlertDisclosure('Study Circle', 'Library gate');

    expect(disclosure).toContain('Destination: Library gate');
    expect(disclosure).toContain('current eligible members of Study Circle, except you');
    expect(disclosure).toContain('group mute preferences are respected');
    expect(disclosure).toContain('new share and fresh consent');
  });

  it('passes the selected-pin consent to the server before native collection', async () => {
    const t = setup();
    const consent = arrivalAlertForSelection(true, pin);

    await t.controller.start(group, 60, false, true, consent);

    expect(t.api.start).toHaveBeenCalledWith(group, 60, consent);
    expect(t.bridge.start).toHaveBeenCalled();
  });

  it('rejects invalid alert pins before requesting device permission', async () => {
    const t = setup();

    await expect(
      t.controller.start(group, 60, false, true, { pinId: 'invalid', consent: true }),
    ).rejects.toThrow('Confirm');

    expect(t.bridge.requestPermission).not.toHaveBeenCalled();
    expect(t.api.start).not.toHaveBeenCalled();
  });

  it('never requests permissions or collects against an unverified/demo gateway', async () => {
    const t = setup(false);
    await expect(t.controller.start(group, 60, false, true)).rejects.toThrow('Verified');
    expect(t.bridge.requestPermission).not.toHaveBeenCalled();
    expect(t.bridge.start).not.toHaveBeenCalled();
  });

  it('requires explicit consent and server admission before collecting', async () => {
    const t = setup();
    await expect(t.controller.start(group, 60, false, false)).rejects.toThrow();
    vi.mocked(t.api.start).mockRejectedValueOnce(new Error('Unauthorized'));
    await expect(t.controller.start(group, 60, false, true)).rejects.toThrow();
    expect(t.bridge.start).not.toHaveBeenCalled();
  });

  it('permission withdrawal stops collection before any further point is sent', async () => {
    const t = setup();
    await t.controller.start(group, 60, true, true);
    await t.point();
    expect(t.api.point).toHaveBeenCalledTimes(1);
    vi.mocked(t.bridge.permission).mockResolvedValue(false);
    await t.point();
    expect(t.bridge.stop).toHaveBeenCalled();
    expect(t.api.stop).toHaveBeenCalledWith(group, share);
    await t.point();
    expect(t.api.point).toHaveBeenCalledTimes(1);
  });

  it('stops foreground-only sharing on background and preserves explicit background opt-in', async () => {
    const t = setup();
    await t.controller.start(group, 60, false, true);
    await t.controller.backgrounded();
    expect(t.controller.state).toBe('stopped');
    const b = setup();
    await b.controller.start(group, 60, true, true);
    await b.controller.backgrounded();
    expect(b.controller.state).toBe('sharing');
    await b.controller.stop();
  });

  it('stops locally while offline and retries server cancellation without resuming collection', async () => {
    const t = setup();
    await t.controller.start(group, 60, true, true);
    vi.mocked(t.api.stop).mockRejectedValueOnce(new Error('Offline'));
    await t.controller.stop();
    expect(t.controller.state).toBe('stop-pending');
    await t.point();
    expect(t.api.point).not.toHaveBeenCalled();
    await t.controller.stop();
    expect(t.controller.state).toBe('stopped');
  });

  it('late share creation after stop cannot start collection', async () => {
    const t = setup();
    let finish!: (share: { id: string; endsAt: string }) => void;

    vi.mocked(t.api.start).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );

    const pending = t.controller.start(group, 60, false, true);
    await vi.waitFor(() => expect(t.api.start).toHaveBeenCalled());
    await t.controller.stop();
    finish({ id: share, endsAt: new Date(Date.now() + 60000).toISOString() });
    await pending;
    expect(t.bridge.start).not.toHaveBeenCalled();
    expect(t.api.stop).toHaveBeenCalledWith(group, share);
  });

  it('native stop failure remains visible and can be retried without further sends', async () => {
    const t = setup();
    await t.controller.start(group, 60, false, true);
    vi.mocked(t.bridge.stop).mockRejectedValueOnce(new Error('Native stop failed'));
    await t.controller.stop();
    expect(t.controller.state).toBe('stop-pending');
    await t.point();
    expect(t.api.point).not.toHaveBeenCalled();
    await t.controller.stop();
    expect(t.controller.state).toBe('stopped');
  });

  it('invalid admitted lifetime is cancelled before native collection', async () => {
    const t = setup();
    vi.mocked(t.api.start).mockResolvedValueOnce({ id: share, endsAt: 'invalid' });
    await expect(t.controller.start(group, 60, false, true)).rejects.toThrow('Invalid');
    expect(t.bridge.start).not.toHaveBeenCalled();
    expect(t.api.stop).toHaveBeenCalledWith(group, share);
  });

  it('backgrounding during foreground admission cannot start collection', async () => {
    const t = setup();
    let finish!: (value: { id: string; endsAt: string }) => void;

    vi.mocked(t.api.start).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );

    const pending = t.controller.start(group, 60, false, true);
    await vi.waitFor(() => expect(t.api.start).toHaveBeenCalled());
    await t.controller.backgrounded();
    finish({ id: share, endsAt: new Date(Date.now() + 60000).toISOString() });
    await pending;
    expect(t.bridge.start).not.toHaveBeenCalled();
    expect(t.api.stop).toHaveBeenCalledWith(group, share);
  });
});
