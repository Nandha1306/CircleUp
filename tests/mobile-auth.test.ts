import { describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  createMobileApi,
  type MobileApi,
  type Session,
} from '../apps/mobile/features/auth/api';
import { LoginController, validateProfile } from '../apps/mobile/features/auth/controller';
import { mobileConfig } from '../apps/mobile/features/auth/config';

const group = {
  id: '00000000-0000-4000-8000-000000000003',
  name: 'Weekend crew',
  currency: 'INR',
  status: 'active' as const,
  ownerId: '00000000-0000-4000-8000-000000000001',
  memberCount: 2,
};

const session: Session = {
  accessToken: 'access-test-only',
  refreshToken: 'refresh-original-test-only',
  expiresIn: 900,
  tokenType: 'Bearer',
};

const profile = {
  displayName: ' Ana ',
  dateOfBirth: '2000-01-01',
  region: 'IN',
  consentVersion: 'v1',
};

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

function setup() {
  const api: MobileApi = {
    requestCode: vi.fn().mockResolvedValue(undefined),
    verify: vi.fn().mockResolvedValue(session),
    refresh: vi.fn().mockResolvedValue({
      ...session,
      accessToken: 'rotated-access',
      refreshToken: 'rotated-refresh-test-only',
    }),
    groups: vi.fn().mockResolvedValue({ items: [group] }),
    logout: vi.fn().mockResolvedValue(undefined),
  };

  let now = Date.UTC(2026, 11, 19);
  return {
    api,
    controller: new LoginController(api, () => now),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

async function signIn(controller: LoginController) {
  await controller.requestCode('ana@example.org');
  await controller.verify('123456');
}

describe('Mobile API and configuration', () => {
  it('sends contract-shaped OTP, mobile profile, bearer, refresh and logout requests', async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({ accepted: true }, 202))
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ items: [group], nextCursor: 'next cursor' }))
      .mockResolvedValueOnce(json({ ...session, refreshToken: 'rotated-refresh-test-only' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    const api = createMobileApi('https://api.example.org/v1', transport);
    await api.requestCode('ana@example.org');
    expect(await api.verify('ana@example.org', '123456', profile)).toEqual(session);
    expect((await api.groups(session.accessToken, 'page +2')).items).toEqual([group]);
    await api.refresh(session.refreshToken!);
    await api.logout(session.accessToken);
    const calls = transport.mock.calls;
    for (const [, options] of calls)
      expect(options!.headers).toMatchObject({ 'X-CircleUp-Client': 'mobile' });
    expect(calls[0][0]).toBe('https://api.example.org/v1/auth/otp/request');
    expect(JSON.parse(calls[0][1]!.body as string)).toEqual({ email: 'ana@example.org' });

    expect(JSON.parse(calls[1][1]!.body as string)).toEqual({
      email: 'ana@example.org',
      code: '123456',
      admin: false,
      profile,
    });

    expect(calls[2][0]).toBe('https://api.example.org/v1/groups?limit=20&cursor=page%20%2B2');
    expect(calls[2][1]!.headers).toMatchObject({ Authorization: 'Bearer access-test-only' });
    expect(JSON.parse(calls[3][1]!.body as string)).toEqual({ refreshToken: session.refreshToken });
    expect(calls[4][1]!.method).toBe('DELETE');
    expect(calls.every(([, options]) => options?.credentials === 'omit')).toBe(true);
  });

  it('rejects MFA challenges, malformed sessions and failed refresh rotation', async () => {
    for (const value of [
      { challengeId: group.id, method: 'totp' },
      { ...session, accessToken: '' },
      { ...session, expiresIn: 0 },
    ]) {
      const api = createMobileApi(
        'https://api.example.org/v1',
        vi.fn<typeof fetch>().mockResolvedValue(json(value)),
      );

      await expect(api.verify('ana@example.org', '123456')).rejects.toBeInstanceOf(ApiError);
    }

    const api = createMobileApi(
      'https://api.example.org/v1',
      vi.fn<typeof fetch>().mockImplementation(async () => json(session)),
    );

    await expect(api.refresh(session.refreshToken!)).rejects.toMatchObject({
      code: 'INVALID_ROTATION',
    });
  });

  it('sanitizes server failures and distinguishes offline and throttled requests', async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json({ code: 'RATE_LIMIT', detail: 'private diagnostic content' }, 429),
      )
      .mockRejectedValueOnce(new Error('private URL and credential'));

    const api = createMobileApi('https://api.example.org/v1', transport);

    await expect(api.requestCode('ana@example.org')).rejects.toMatchObject({
      status: 429,
      message: 'Too many attempts. Wait a little before trying again.',
    });

    await expect(api.requestCode('ana@example.org')).rejects.toMatchObject({
      code: 'NETWORK_UNAVAILABLE',
    });
  });

  it('aborts a stalled network request', async () => {
    const transport: typeof fetch = (_url, options) =>
      new Promise((_resolve, reject) => {
        options!.signal!.addEventListener('abort', () => reject(new Error('Aborted')), {
          once: true,
        });
      });

    await expect(
      createMobileApi('https://api.example.org/v1', transport, 10).requestCode('ana@example.org'),
    ).rejects.toMatchObject({ code: 'NETWORK_UNAVAILABLE' });
  });

  it('rejects malformed group responses instead of opening invalid groups', async () => {
    const api = createMobileApi(
      'https://api.example.org/v1',
      vi.fn<typeof fetch>().mockResolvedValue(json({ items: [{ ...group, memberCount: -1 }] })),
    );

    await expect(api.groups('test')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('requires an explicit HTTPS production gateway and restricts mock HTTP to local development', () => {
    expect(mobileConfig(true).baseUrl).toBe('http://127.0.0.1:17880/v1');
    expect(mobileConfig(true, 'http://10.0.2.2:17880/v1', 'mock').mode).toBe('mock');

    expect(mobileConfig(false, 'https://api.example.org/v1/', 'gateway').baseUrl).toBe(
      'https://api.example.org/v1',
    );

    for (const [dev, url, mode] of [
      [false, undefined, 'gateway'],
      [false, 'http://localhost/v1', 'gateway'],
      [false, 'https://api.example.org/v1', 'mock'],
      [true, 'http://192.0.2.1/v1', 'mock'],
      [true, 'https://user:password@example.org/v1', 'gateway'],
      [true, 'https://api.example.org/v1?token=test', 'gateway'],
      [true, 'https://api.example.org/wrong', 'gateway'],
    ] as const) {
      expect(() => mobileConfig(dev, url, mode)).toThrow();
    }
  });
});

describe('Mobile sign-in state and sessions', () => {
  it('opens the group list after a valid code and sends registration profile only for signup', async () => {
    const { api, controller } = setup();
    await controller.requestCode(' ANA@example.org ', profile);
    expect(controller.state.screen).toBe('code');
    await controller.verify('123456');

    expect(api.verify).toHaveBeenCalledWith('ana@example.org', '123456', {
      ...profile,
      displayName: 'Ana',
    });

    expect(controller.state).toMatchObject({ screen: 'groups', groups: [group], busy: false });
    expect(JSON.stringify(controller.state)).not.toContain('access-test-only');
    expect(JSON.stringify(controller.state)).not.toContain('refresh-original-test-only');
  });

  it('rejects invalid calendar dates and incomplete input before calling Identity', async () => {
    const { api, controller } = setup();
    await controller.requestCode('bad-email');
    await controller.requestCode('ana@example.org', { ...profile, dateOfBirth: '2000-02-30' });
    expect(api.requestCode).not.toHaveBeenCalled();
    expect(() => validateProfile({ ...profile, dateOfBirth: '2099-01-01' }, Date.now())).toThrow();
    await controller.requestCode('ana@example.org');
    await controller.verify('123');
    expect(api.verify).not.toHaveBeenCalled();
  });

  it('keeps an expired OTP on the code screen and limits resend clicks', async () => {
    const { api, controller, advance } = setup();
    vi.mocked(api.verify).mockRejectedValue(new ApiError(401, 'OTP_EXPIRED', 'Code expired'));
    await controller.requestCode('ana@example.org');
    await controller.verify('123456');
    expect(controller.state).toMatchObject({ screen: 'code', error: 'Code expired' });
    await controller.resend();
    expect(api.requestCode).toHaveBeenCalledTimes(1);
    advance(60_001);
    await controller.resend();
    expect(api.requestCode).toHaveBeenCalledTimes(2);
    expect(controller.state.error).toBeUndefined();
  });

  it('ignores duplicate submissions and an old OTP request after changing email', async () => {
    const { api, controller } = setup();
    let complete!: () => void;

    vi.mocked(api.requestCode).mockImplementation(
      () =>
        new Promise(resolve => {
          complete = resolve;
        }),
    );

    const pending = controller.requestCode('ana@example.org');
    await controller.requestCode('other@example.org');
    expect(api.requestCode).toHaveBeenCalledTimes(1);
    controller.editEmail();
    complete();
    await pending;
    expect(controller.state.screen).toBe('email');
  });

  it('refreshes once after an expired bearer, then uses the rotated credentials', async () => {
    const { api, controller } = setup();

    vi.mocked(api.groups)
      .mockRejectedValueOnce(new ApiError(401, 'EXPIRED', 'Expired'))
      .mockResolvedValue({ items: [group] });

    await signIn(controller);
    expect(api.refresh).toHaveBeenCalledExactlyOnceWith(session.refreshToken);
    expect(api.groups).toHaveBeenLastCalledWith('rotated-access', undefined);
    expect(controller.state.screen).toBe('groups');
  });

  it('renews an elapsed session before a read and signs out if refresh is rejected', async () => {
    const { api, controller, advance } = setup();
    await signIn(controller);
    advance(901_000);
    vi.mocked(api.refresh).mockRejectedValue(new ApiError(401, 'REVOKED', 'Revoked'));
    await controller.loadGroups();
    expect(api.refresh).toHaveBeenCalledTimes(1);
    expect(controller.state).toMatchObject({ screen: 'email', groups: [], busy: false });
  });

  it('does not loop refresh requests when the rotated bearer is also refused', async () => {
    const { api, controller } = setup();
    vi.mocked(api.groups).mockRejectedValue(new ApiError(401, 'REVOKED', 'Revoked'));
    await signIn(controller);
    expect(api.refresh).toHaveBeenCalledTimes(1);
    expect(api.groups).toHaveBeenCalledTimes(2);
    expect(controller.state).toMatchObject({ screen: 'email', groups: [], busy: false });
  });

  it('stays signed in when the connection drops during a renewal, and signs out when the server refuses', async () => {
    const { api, controller, advance } = setup();
    await signIn(controller);
    advance(901_000);
    vi.mocked(api.refresh).mockRejectedValueOnce(new ApiError(0, 'NETWORK_UNAVAILABLE', 'Offline'));
    await controller.loadGroups();
    expect(controller.state).toMatchObject({ screen: 'groups', error: 'Offline' });

    vi.mocked(api.refresh).mockRejectedValueOnce(new ApiError(503, 'UNAVAILABLE', 'Busy'));
    await expect(controller.accessToken()).rejects.toMatchObject({ status: 503 });
    expect(controller.state.screen).toBe('groups');

    vi.mocked(api.refresh).mockRejectedValueOnce(new ApiError(401, 'SESSION_EXPIRED', 'Refused'));
    await controller.loadGroups();
    expect(controller.state.screen).toBe('email');
  });

  it('keeps empty/offline states usable without refreshing on a non-auth failure', async () => {
    const { api, controller } = setup();
    vi.mocked(api.groups).mockResolvedValueOnce({ items: [] });
    await signIn(controller);
    expect(controller.state).toMatchObject({ screen: 'groups', groups: [] });
    vi.mocked(api.groups).mockRejectedValueOnce(new ApiError(0, 'NETWORK_UNAVAILABLE', 'Offline'));
    await controller.loadGroups();
    expect(controller.state).toMatchObject({ screen: 'groups', error: 'Offline', busy: false });
    expect(api.refresh).not.toHaveBeenCalled();
    await controller.loadGroups();
    expect(controller.state.groups).toEqual([group]);
  });

  it('paginates with the cursor and deduplicates groups', async () => {
    const { api, controller } = setup();

    vi.mocked(api.groups)
      .mockResolvedValueOnce({ items: [group], nextCursor: 'page-two' })
      .mockResolvedValueOnce({ items: [group] });

    await signIn(controller);
    await controller.loadGroups(true);
    expect(api.groups).toHaveBeenLastCalledWith(session.accessToken, 'page-two');
    expect(controller.state.groups).toHaveLength(1);
    expect(controller.state.nextCursor).toBeUndefined();
  });

  it('clears local access immediately and ignores late group responses after logout', async () => {
    const { api, controller } = setup();
    await signIn(controller);
    let complete!: (value: { items: (typeof group)[] }) => void;

    vi.mocked(api.groups).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          complete = resolve;
        }),
    );

    const pending = controller.loadGroups();
    vi.mocked(api.logout).mockRejectedValueOnce(new Error('Offline'));
    await controller.logout();
    complete({ items: [group] });
    await pending;
    expect(controller.state).toMatchObject({ screen: 'email', groups: [], busy: false });
    expect(controller.state.error).toContain('Server sign-out could not be confirmed');
    expect(api.logout).toHaveBeenCalledWith(session.accessToken);
  });
});

describe('Location credential lifecycle', () => {
  it('passes the current session token to bounded logout cleanup while clearing local UI immediately', async () => {
    const { api, controller } = setup();
    await signIn(controller);
    let received: string | undefined;
    let release!: () => void;
    controller.onBeforeLogout(token => {
      received = token;
      return new Promise<void>(resolve => { release = resolve; });
    });
    const pending = controller.logout();
    expect(received).toBe(session.accessToken);
    expect(controller.state.screen).toBe('email');
    expect(api.logout).not.toHaveBeenCalled();
    release();
    await pending;
    expect(api.logout).toHaveBeenCalledWith(session.accessToken);
  });

  it('clears local auth immediately, waits for location stop, then revokes the session', async () => {
    const { api, controller } = setup();
    await signIn(controller);
    let complete!: () => void;
    const order: string[] = [];
    controller.onBeforeLogout(
      () => new Promise<void>(resolve => {
        order.push('cleanup-start');
        complete = () => {
          order.push('cleanup-finished');
          resolve();
        };
      }),
    );

    const pending = controller.logout();
    expect(controller.state.screen).toBe('email');
    expect(api.logout).not.toHaveBeenCalled();
    expect(order).toEqual(['cleanup-start']);

    complete();
    await pending;
    expect(order).toEqual(['cleanup-start', 'cleanup-finished']);
    expect(api.logout).toHaveBeenCalledWith(session.accessToken);
  });

  it('still revokes the session when feature cleanup fails', async () => {
    const { api, controller } = setup();
    await signIn(controller);
    controller.onBeforeLogout(async () => {
      throw new Error('offline stop');
    });

    await controller.logout();
    expect(controller.state.screen).toBe('email');
    expect(api.logout).toHaveBeenCalledWith(session.accessToken);
  });

  it('shares refresh across group, photo and location callers', async () => {
    const { api, controller, advance } = setup();
    await signIn(controller);
    advance(901000);
    let finish!: (value: Session) => void;

    vi.mocked(api.refresh).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );

    const groups = controller.loadGroups();
    const location = controller.locationCredential();
    const photo = controller.accessToken();
    finish({ ...session, accessToken: 'shared-access' });
    await groups;
    expect((await location).token).toBe('shared-access');
    expect(await photo).toBe('shared-access');
    expect(api.refresh).toHaveBeenCalledTimes(1);
  });

  it('returns only a bounded access credential and shares token refresh', async () => {
    const { api, controller, advance } = setup();
    await signIn(controller);
    expect(await controller.locationCredential()).not.toHaveProperty('refreshToken');
    advance(601000);

    const credentials = await Promise.all([
      controller.locationCredential(),
      controller.locationCredential(),
    ]);

    expect(credentials[0].token).toBe('rotated-access');
    expect(credentials[1]).toEqual(credentials[0]);
    expect(api.refresh).toHaveBeenCalledTimes(1);
  });

  it('logout invalidates pending refresh and invokes collection cleanup', async () => {
    const { api, controller, advance } = setup();
    await signIn(controller);
    advance(601000);
    let complete!: (value: Session) => void;

    vi.mocked(api.refresh).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          complete = resolve;
        }),
    );

    const clear = vi.fn();
    controller.onSessionCleared(clear);
    const pending = controller.locationCredential();
    const denied = expect(pending).rejects.toMatchObject({ status: 401 });
    await controller.logout();
    complete(session);
    await denied;
    expect(clear).toHaveBeenCalledTimes(1);
    await expect(controller.locationCredential()).rejects.toMatchObject({ status: 401 });
  });
});

describe('Media session bridge', () => {
  it('shares refresh rotation between group loading and album requests', async () => {
    const { api, controller, advance } = setup();
    await signIn(controller);
    advance(901000);
    let finish!: (value: Session) => void;

    vi.mocked(api.refresh).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );

    const groups = controller.loadGroups();
    const token = controller.accessToken();
    finish({ ...session, accessToken: 'combined-access' });
    await groups;
    expect(await token).toBe('combined-access');
    expect(api.refresh).toHaveBeenCalledTimes(1);
  });

  it('renews shortly before the token ends, so it cannot expire on its way', async () => {
    const { api, controller, advance } = setup();
    await signIn(controller);

    advance(869_000);
    expect(await controller.accessToken()).toBe('access-test-only');
    expect(api.refresh).not.toHaveBeenCalled();

    advance(2_000);
    expect(await controller.accessToken()).toBe('rotated-access');
  });

  it('shares one refresh across concurrent album requests', async () => {
    const { api, controller, advance } = setup();
    await signIn(controller);
    advance(901000);

    expect(await Promise.all([controller.accessToken(), controller.accessToken()])).toEqual([
      'rotated-access',
      'rotated-access',
    ]);

    expect(api.refresh).toHaveBeenCalledTimes(1);
  });

  it('never restores access after logout during a pending refresh', async () => {
    const { api, controller, advance } = setup();
    await signIn(controller);
    advance(901000);
    let finish!: (value: Session) => void;

    vi.mocked(api.refresh).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = resolve;
        }),
    );

    const pending = controller.accessToken();
    const rejection = expect(pending).rejects.toMatchObject({ status: 401 });
    await controller.logout();
    finish(session);
    await rejection;
    expect(controller.state.screen).toBe('email');
  });
});

describe('Saved sign-in', () => {
  function saved(token: string | null = null) {
    const { api } = setup();
    let kept = token;
    const store = {
      load: vi.fn(async () => kept),
      save: vi.fn(async (next: string) => { kept = next; }),
      clear: vi.fn(async () => { kept = null; }),
    };
    const start = () => new LoginController(api, undefined, store);
    return { api, store, start, kept: () => kept };
  }
  const settled = () => new Promise(resolve => setImmediate(resolve));

  it('opens the circles again after the app was closed, with a new refresh token each time', async () => {
    const { api, start, kept } = saved();
    const first = start();
    await first.restore();
    expect(first.state).toMatchObject({ screen: 'email', restoring: undefined });
    expect(api.refresh).not.toHaveBeenCalled();
    await signIn(first);
    await settled();
    expect(kept()).toBe(session.refreshToken);

    const second = start();
    expect(second.state.restoring).toBe('trying');
    await second.restore();
    expect(api.refresh).toHaveBeenCalledExactlyOnceWith(session.refreshToken);
    expect(second.state).toMatchObject({ screen: 'groups', restoring: undefined, groups: [group] });
    expect(await second.accessToken()).toBe('rotated-access');
    await settled();
    expect(kept()).toBe('rotated-refresh-test-only');
  });

  it('keeps a teen on the parent approval page', async () => {
    const { api, start } = saved('refresh-saved-test-only');
    vi.mocked(api.refresh).mockResolvedValue({ ...session, accountState: 'WAITING_FOR_PARENT' });
    const controller = start();
    await controller.restore();
    expect(controller.state.screen).toBe('waiting');
    expect(api.groups).not.toHaveBeenCalled();
  });

  it('removes the saved sign-in on sign-out, even when the server cannot be reached', async () => {
    const { api, start, kept } = saved('refresh-saved-test-only');
    vi.mocked(api.logout).mockRejectedValue(new ApiError(0, 'NETWORK_UNAVAILABLE', 'Offline'));
    const controller = start();
    await controller.restore();
    await controller.logout();
    await settled();
    expect(kept()).toBeNull();
  });

  it('offers another try without a connection, and asks for a new sign-in when refused', async () => {
    const { api, start, kept } = saved('refresh-saved-test-only');
    const controller = start();
    vi.mocked(api.refresh).mockRejectedValueOnce(new ApiError(0, 'NETWORK_UNAVAILABLE', 'Offline'));
    await controller.restore();
    expect(controller.state).toMatchObject({ restoring: 'failed', error: 'Offline', busy: false });
    expect(kept()).toBe('refresh-saved-test-only');

    vi.mocked(api.refresh).mockRejectedValueOnce(new ApiError(401, 'SESSION_EXPIRED', 'Refused'));
    await controller.restore();
    await settled();
    expect(controller.state).toMatchObject({ screen: 'email', restoring: undefined });
    expect(kept()).toBeNull();
  });

  it('lets the member choose email sign-in instead of waiting for the server', async () => {
    const { api, start, kept } = saved('refresh-saved-test-only');
    let answer!: (value: Session) => void;
    vi.mocked(api.refresh).mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    const controller = start();
    const opening = controller.restore();
    await settled();
    controller.forgetSavedSession();
    answer(session);
    await opening;
    await settled();
    expect(controller.state).toMatchObject({ screen: 'email', restoring: undefined, busy: false });
    expect(kept()).toBeNull();
  });
});
