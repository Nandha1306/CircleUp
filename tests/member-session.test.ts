import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemberSession } from '../packages/member-ui/session.js';

// These labels exercise client state only; they are never accepted by a server verifier.
function response(seconds: number, sessionId = 'session-one') {
  const payload = { sub: 'user-one', sid: sessionId, email: 'member@example.test', exp: Math.floor(Date.now() / 1000) + seconds };
  return { accessToken: 'fixture.' + btoa(JSON.stringify(payload)) + '.fixture', refreshToken: 'memory-only' };
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
describe('member session lifecycle', () => {
  it('keeps the local roster transport after bootstrap and refreshes once at 14m30s', async () => {
    vi.useFakeTimers();
    const local = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(response(900)));
    vi.stubGlobal('fetch', local);
    const owner = new MemberSession({
      origin: 'https://identity.example', platform: 'mobile', fetch: local, changed() {},
    });
    await owner.verify('member@example.test', '123456');
    const ordinary = vi.fn().mockRejectedValue(new Error('Untrusted local CA'));
    vi.stubGlobal('fetch', ordinary);
    vi.advanceTimersByTime(869_000);
    const initial = await owner.access();
    expect(local).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    const next = response(900);
    local.mockResolvedValueOnce(Response.json(next));
    expect(await Promise.all([owner.access(), owner.access()])).toEqual([next.accessToken, next.accessToken]);
    expect(initial).not.toEqual(next.accessToken);
    expect(local).toHaveBeenCalledTimes(2);
    expect(local.mock.calls[1][0]).toBe('https://identity.example/v1/auth/session/refresh');
    expect(ordinary).not.toHaveBeenCalled();
  });

  it.each(['web', 'mobile'] as const)('reuses %s credential transport for profile changes', async platform => {
    const profile = { id: 'user-one', displayName: 'New name' };
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(response(300)))
      .mockResolvedValueOnce(Response.json(profile));
    vi.stubGlobal('fetch', fetch);
    const member = new MemberSession({ origin: 'https://identity.example', platform, changed() {} });
    await member.verify('member@example.test', '123456');
    expect(await member.profile('New name')).toEqual(profile);
    const [url, request] = fetch.mock.calls[1];
    expect(url).toBe('https://identity.example/v1/auth/profile');
    expect(request.method).toBe('PATCH');
    expect(JSON.parse(request.body)).toEqual({ displayName: 'New name' });
    expect(request.headers.Authorization).toBe(platform === 'mobile' ? 'Bearer ' + await member.access() : undefined);
  });

  it('discards profile responses from a disposed login', async () => {
    let finish!: (value: Response) => void;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(response(300)))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })));
    const member = new MemberSession({ origin: 'https://identity.example', platform: 'mobile', changed() {} });
    await member.verify('member@example.test', '123456');
    const pending = member.profile();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    member.dispose();
    finish(Response.json({ displayName: 'Old account' }));
    await expect(pending).rejects.toThrow('Session changed');
  });
  it('does not start a profile write if logout wins the credential wait', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(response(300)));
    vi.stubGlobal('fetch', fetch);
    const member = new MemberSession({ origin: 'https://identity.example', platform: 'web', changed() {} });
    await member.verify('member@example.test', '123456');
    const pending = member.profile('Old account name');
    member.dispose();
    await expect(pending).rejects.toThrow('Session changed');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('serializes concurrent native rotations and keeps credentials in the explicit body', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(response(10))).mockResolvedValueOnce(Response.json(response(300)));
    vi.stubGlobal('fetch', fetch);
    const member = new MemberSession({ origin: 'https://identity.example', platform: 'mobile', changed() {} });
    await member.verify('member@example.test', '123456');
    const values = await Promise.all([member.access(), member.access(), member.access()]);
    expect(new Set(values).size).toBe(1); expect(fetch).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ refreshToken: 'memory-only' });
    expect(fetch.mock.calls[1][1].credentials).toBe('omit');
  });

  it('uses the browser cookie on refresh and excludes refresh credentials from its body', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(response(10))).mockResolvedValueOnce(Response.json(response(300)));
    vi.stubGlobal('fetch', fetch);
    const member = new MemberSession({ origin: 'https://identity.example', platform: 'web', changed() {} });
    await member.verify('member@example.test', '123456'); await member.access();
    expect(fetch.mock.calls[1][1].credentials).toBe('include');
    expect(fetch.mock.calls[1][1].body).toBeUndefined();
  });

  it('prevents a late rotation from restoring a disposed login', async () => {
    let finish!: (value: Response) => void;
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(response(10)))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })));
    const member = new MemberSession({ origin: 'https://identity.example', platform: 'mobile', changed() {} });
    await member.verify('member@example.test', '123456');
    const rotating = member.access(); member.dispose(); finish(Response.json(response(300)));
    await expect(rotating).rejects.toThrow('Session changed'); expect(member.identity).toBeUndefined();
  });

  /** Build a web session whose render callback is counted. */
  function webSession() {
    const changed = vi.fn();
    return { changed, member: new MemberSession({ origin: 'https://identity.example', platform: 'web', changed }) };
  }

  it('reopens the login from the browser cookie after a page refresh', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(response(300)));
    vi.stubGlobal('fetch', fetch);
    const { member, changed } = webSession();

    await member.restore();

    expect(member.identity?.userId).toBe('user-one');
    expect(changed).toHaveBeenCalledTimes(1);
    const [url, request] = fetch.mock.calls[0];
    expect(url).toBe('https://identity.example/v1/auth/session/refresh');
    expect(request).toMatchObject({ method: 'POST', credentials: 'include', keepalive: true, body: undefined });
  });

  it('stays quietly signed out when no login is saved or the network fails', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockRejectedValueOnce(new TypeError('offline'));
    vi.stubGlobal('fetch', fetch);
    const { member, changed } = webSession();

    await member.restore();
    await member.restore();

    expect(member.identity).toBeUndefined();
    // A change would tell the page that a login ended and drop an open invitation link.
    expect(changed).not.toHaveBeenCalled();
  });

  it('never restores on mobile, which has no browser cookie', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);

    await new MemberSession({ origin: 'https://identity.example', platform: 'mobile', changed() {} }).restore();

    expect(fetch).not.toHaveBeenCalled();
  });

  it('ignores a restore that finishes after the page was closed', async () => {
    let finish!: (value: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => { finish = resolve; })));
    const { member } = webSession();

    const restoring = member.restore();
    member.dispose(false);
    finish(Response.json(response(300)));
    await restoring;

    expect(member.identity).toBeUndefined();
  });

  it('takes turns with other tabs before using the shared cookie', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(response(300)));
    const request = vi.fn((_name: string, run: () => Promise<unknown>) => run());
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('navigator', { locks: { request } });

    await webSession().member.restore();

    expect(request).toHaveBeenCalledWith('circleup-session-refresh', expect.any(Function));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('signs out instead of becoming the person who signed in on another tab', async () => {
    const other = response(300);
    other.accessToken = 'fixture.' + btoa(JSON.stringify({
      sub: 'user-two', sid: 'session-two', email: 'other@example.test', exp: Math.floor(Date.now() / 1000) + 300,
    })) + '.fixture';
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json(response(10)))
      .mockResolvedValueOnce(Response.json(other)));
    const { member } = webSession();
    await member.verify('member@example.test', '123456');

    await expect(member.access()).rejects.toThrow('Session changed');

    expect(member.identity).toBeUndefined();
  });

  it('clears login on denied refresh and rejects an already cancelled request', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(response(10))).mockResolvedValueOnce(new Response(null, { status: 401 }));
    vi.stubGlobal('fetch', fetch);
    const member = new MemberSession({ origin: 'https://identity.example', platform: 'mobile', changed() {} });
    await member.verify('member@example.test', '123456');
    const controller = new AbortController(); controller.abort();
    await expect(member.access(controller.signal)).rejects.toThrow('Request cancelled');
    expect(fetch).toHaveBeenCalledTimes(1);
    await expect(member.access()).rejects.toMatchObject({ status: 401 }); expect(member.identity).toBeUndefined();
  });

  it('waits for registered location cleanup while access is valid before logout revokes the session', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(response(300)))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    const member = new MemberSession({ origin: 'https://identity.example', platform: 'mobile', changed() {} });
    await member.verify('member@example.test', '123456');
    const token = await member.access();
    const order: string[] = [];
    let cleanupStarted!: () => void;
    let finishCleanup!: () => void;
    const started = new Promise<void>(resolve => { cleanupStarted = resolve; });
    const gate = new Promise<void>(resolve => { finishCleanup = resolve; });

    member.onBeforeLogout(async () => {
      order.push('cleanup-start');
      cleanupStarted();
      expect(member.identity?.userId).toBe('user-one');
      expect(await member.access()).toBe(token);
      await gate;
      order.push('cleanup-finished');
    });

    const loggingOut = member.logout();
    await started;

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(member.identity?.userId).toBe('user-one');
    finishCleanup();
    await loggingOut;

    expect(order).toEqual(['cleanup-start', 'cleanup-finished']);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1][0]).toBe('https://identity.example/v1/auth/session');
    expect(fetch.mock.calls[1][1]).toMatchObject({
      method: 'DELETE',
      headers: expect.objectContaining({ Authorization: 'Bearer ' + token }),
    });
    expect(member.identity).toBeUndefined();
  });

  it('does not run an unregistered before-logout callback', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(response(300)))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    const member = new MemberSession({ origin: 'https://identity.example', platform: 'mobile', changed() {} });
    await member.verify('member@example.test', '123456');
    const cleanup = vi.fn(async () => {});
    const unregister = member.onBeforeLogout(cleanup);

    unregister();
    await member.logout();

    expect(cleanup).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(member.identity).toBeUndefined();
  });

  it('clears before-logout callbacks when a login is disposed and replaced', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(response(300)))
      .mockResolvedValueOnce(Response.json(response(300, 'session-two')))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    const member = new MemberSession({ origin: 'https://identity.example', platform: 'mobile', changed() {} });
    await member.verify('member@example.test', '123456');
    const staleCleanup = vi.fn(async () => {});
    member.onBeforeLogout(staleCleanup);

    member.dispose();
    await member.verify('member@example.test', '654321');
    await member.logout();

    expect(staleCleanup).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(member.identity).toBeUndefined();
  });

  it('continues logout when a before-logout cleanup fails', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(response(300)))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    const member = new MemberSession({ origin: 'https://identity.example', platform: 'mobile', changed() {} });
    await member.verify('member@example.test', '123456');
    member.onBeforeLogout(async () => {
      expect(await member.access()).toBeTruthy();
      throw new Error('location stop failed');
    });

    await expect(member.logout()).resolves.toBeUndefined();

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(member.identity).toBeUndefined();
  });

  it('does not revoke a replacement login accepted while logout cleanup is pending', async () => {
    const replacement = response(300, 'session-two');
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(response(300)))
      .mockResolvedValueOnce(Response.json(replacement))
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    const member = new MemberSession({ origin: 'https://identity.example', platform: 'mobile', changed() {} });
    await member.verify('member@example.test', '123456');
    let finishCleanup!: () => void;
    const gate = new Promise<void>(resolve => { finishCleanup = resolve; });
    member.onBeforeLogout(() => gate);

    const loggingOut = member.logout();
    await Promise.resolve();
    await member.verify('member@example.test', '654321');
    finishCleanup();
    await loggingOut;

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(member.identity?.sessionId).toBe('session-two');
    expect(await member.access()).toBe(replacement.accessToken);
  });

  it('does not dispose a replacement login when the old logout request is in flight', async () => {
    const replacement = response(300, 'session-two');
    let finishLogout!: (response: Response) => void;
    const pendingLogout = new Promise<Response>(resolve => { finishLogout = resolve; });
    let logoutStarted!: () => void;
    const started = new Promise<void>(resolve => { logoutStarted = resolve; });
    const replies = [Response.json(response(300)), Response.json(replacement)];
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation((_input, init) => {
      if (init?.method === 'DELETE') {
        logoutStarted();
        return pendingLogout;
      }

      return Promise.resolve(replies.shift()!);
    });
    vi.stubGlobal('fetch', fetch);
    const member = new MemberSession({ origin: 'https://identity.example', platform: 'mobile', changed() {} });
    await member.verify('member@example.test', '123456');

    const loggingOut = member.logout();
    await started;
    await member.verify('member@example.test', '654321');
    finishLogout(new Response(null, { status: 204 }));
    await loggingOut;

    expect(member.identity?.sessionId).toBe('session-two');
    expect(await member.access()).toBe(replacement.accessToken);
  });

  it('allows the same login to refresh during logout cleanup', async () => {
    const refreshed = response(300, 'session-one');
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(response(10)))
      .mockResolvedValueOnce(Response.json(refreshed))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    const member = new MemberSession({ origin: 'https://identity.example', platform: 'mobile', changed() {} });
    await member.verify('member@example.test', '123456');
    member.onBeforeLogout(async () => {
      expect(await member.access()).toBe(refreshed.accessToken);
    });

    await member.logout();

    expect(fetch).toHaveBeenCalledTimes(3);
    expect(fetch.mock.calls[2][1]).toMatchObject({
      method: 'DELETE',
      headers: expect.objectContaining({ Authorization: 'Bearer ' + refreshed.accessToken }),
    });
    expect(member.identity).toBeUndefined();
  });

  it('keeps a replacement login when the older logout refresh is still pending', async () => {
    const oldRefresh = response(300, 'session-one');
    const replacement = response(300, 'session-two');
    replacement.refreshToken = 'replacement-refresh-only';
    const replacementRefresh = response(600, 'session-two');
    let refreshCalls = 0;
    let finishRefresh!: (response: Response) => void;
    const pendingRefresh = new Promise<Response>(resolve => { finishRefresh = resolve; });
    let refreshStarted!: () => void;
    const started = new Promise<void>(resolve => { refreshStarted = resolve; });
    const verifyReplies = [Response.json(response(10)), Response.json(replacement)];
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation((input, init) => {
      if (String(input).endsWith('/session/refresh')) {
        refreshCalls++;

        if (refreshCalls === 1) {
          refreshStarted();
          return pendingRefresh;
        }

        expect(JSON.parse(String(init?.body))).toEqual({
          refreshToken: 'replacement-refresh-only',
        });
        return Promise.resolve(Response.json(replacementRefresh));
      }

      if (init?.method === 'DELETE') return Promise.resolve(new Response(null, { status: 204 }));
      return Promise.resolve(verifyReplies.shift()!);
    });
    vi.stubGlobal('fetch', fetch);
    const member = new MemberSession({ origin: 'https://identity.example', platform: 'mobile', changed() {} });
    await member.verify('member@example.test', '123456');

    const loggingOut = member.logout();
    await started;
    await member.verify('member@example.test', '654321');
    finishRefresh(Response.json(oldRefresh));
    await expect(loggingOut).resolves.toBeUndefined();

    expect(fetch.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
    expect(member.identity?.sessionId).toBe('session-two');
    expect(await member.access()).toBe(replacement.accessToken);

    await member.refresh();

    expect(refreshCalls).toBe(2);
    expect(await member.access()).toBe(replacementRefresh.accessToken);
    expect(member.identity?.sessionId).toBe('session-two');
  });
});

describe('member session through an outage', () => {
  const origin = 'https://identity.example';

  it.each([
    ['offline', () => Promise.reject(new TypeError('offline'))],
    ['rate limited', () => Promise.resolve(new Response(null, { status: 429 }))],
    ['a server error', () => Promise.resolve(new Response(null, { status: 500 }))],
  ])('keeps the login when the refresh is %s', async (_name, failure) => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(response(10))).mockImplementationOnce(failure)
      .mockResolvedValueOnce(Response.json(response(300)));
    vi.stubGlobal('fetch', fetch);
    const member = new MemberSession({ origin, platform: 'mobile', changed() {} });
    await member.verify('member@example.test', '123456');

    await expect(member.access()).rejects.toBeTruthy();
    expect(member.identity?.userId).toBe('user-one');
    await expect(member.access()).resolves.toContain('fixture.');
  });

  it.each([401, 403])('signs out when the refresh is refused with %s', async status => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(response(10)))
      .mockResolvedValueOnce(new Response(null, { status }));
    vi.stubGlobal('fetch', fetch);
    const member = new MemberSession({ origin, platform: 'mobile', changed() {} });
    await member.verify('member@example.test', '123456');

    await expect(member.access()).rejects.toMatchObject({ status });
    expect(member.identity).toBeUndefined();
  });

  it('restores a saved login by itself once the network returns', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockImplementation(async () => Response.json(response(300)));
    vi.stubGlobal('fetch', fetch);
    const connection = vi.fn();
    const member = new MemberSession({ origin, platform: 'web', changed() {}, connection });

    await member.restore();
    expect(member.reconnecting).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(member.identity).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2000);

    expect(member.identity?.userId).toBe('user-one');
    expect(member.reconnecting).toBe(false);
    expect(connection).toHaveBeenCalledTimes(1);
  });

  it('stops retrying once the screen is closed', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockRejectedValue(new TypeError('offline'));
    vi.stubGlobal('fetch', fetch);
    const member = new MemberSession({ origin, platform: 'web', changed() {} });

    await member.restore();
    member.dispose(false);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

it('ignores a saved login that is still being restored once somebody else signs in', async () => {
  let finish!: (value: Response) => void;
  const fetch = vi.fn()
    .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }))
    .mockImplementation(async () => Response.json(response(300, 'new-session')));
  vi.stubGlobal('fetch', fetch);
  const changed = vi.fn();
  const member = new MemberSession({ origin: 'https://identity.example', platform: 'web', changed });

  const restoring = member.restore();
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const signingIn = member.verify('member@example.test', '123456');
  finish(Response.json(response(300, 'old-session')));
  await Promise.all([restoring, signingIn]);

  expect(member.identity?.sessionId).toBe('new-session');
  expect(changed).toHaveBeenCalledTimes(1);
});


it('exposes only known registration codes for the separate account-details step', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ code: 'PROFILE_REQUIRED', message: 'internal detail' }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ code: 'INTERNAL_SECRET', message: 'private failure' }, { status: 500 }));
  vi.stubGlobal('fetch', fetch);
  const member = new MemberSession({ origin: '', platform: 'web', changed() {} });
  await expect(member.verify('new@example.test', '123456')).rejects.toMatchObject({ status: 400, code: 'PROFILE_REQUIRED' });
  await expect(member.verify('new@example.test', '123456')).rejects.toMatchObject({ status: 500, code: undefined });
  member.dispose(false);
});
