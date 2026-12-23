import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemberSession } from '../packages/member-ui/session.js';

// These labels exercise client state only; they are never accepted by a server verifier.
function response(seconds: number, sessionId = 'session-one') {
  const payload = { sub: 'user-one', sid: sessionId, email: 'member@example.test', exp: Math.floor(Date.now() / 1000) + seconds };
  return { accessToken: 'fixture.' + btoa(JSON.stringify(payload)) + '.fixture', refreshToken: 'memory-only' };
}
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
describe('member session lifecycle', () => {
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
