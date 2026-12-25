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
});
