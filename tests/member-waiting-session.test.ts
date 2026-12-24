import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemberSession } from '../packages/member-ui/session.js';

function credentials(state: 'ACTIVE' | 'WAITING_FOR_PARENT') {
  const payload = { sub: 'teen-one', sid: 'session-one', email: 'teen@example.test', exp: Math.floor(Date.now() / 1000) + 300 };
  return { accessToken: 'fixture.' + btoa(JSON.stringify(payload)) + '.fixture', refreshToken: 'memory-refresh', accountState: state };
}
afterEach(() => { vi.unstubAllGlobals(); });
describe('waiting member session', () => {
  it('rejects an unknown account state instead of granting normal presentation state', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ...credentials('ACTIVE'), accountState: 'unknown' })));
    const session = new MemberSession({ origin: '', platform: 'web', changed() {} });
    await expect(session.verify('teen@example.test', '123456')).rejects.toThrow('Invalid login response');
    expect(session.identity).toBeUndefined();
    expect(session.waitingIdentity).toBeUndefined();
  });
  it('keeps a waiting identity separate and rejects normal access', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(credentials('WAITING_FOR_PARENT'))));
    const session = new MemberSession({ origin: 'https://identity.example', platform: 'mobile', changed() {} });
    await session.verify('teen@example.test', '123456');
    expect(session.identity).toBeUndefined();
    expect(session.waitingForParent).toBe(true);
    expect((await session.guardianAccess()).length).toBeGreaterThan(0);
    await expect(session.access()).rejects.toMatchObject({ code: 'PARENT_APPROVAL_REQUIRED' });
  });
  it('force refreshes a waiting credential and promotes it after approval', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(credentials('WAITING_FOR_PARENT')))
      .mockResolvedValueOnce(Response.json({ ...credentials('ACTIVE'), refreshToken: 'rotated' }));
    vi.stubGlobal('fetch', fetch);
    const session = new MemberSession({ origin: 'https://identity.example', platform: 'mobile', changed() {} });
    await session.verify('teen@example.test', '123456');
    await session.refresh();
    expect(session.waitingIdentity).toBeUndefined();
    expect(session.identity?.email).toBe('teen@example.test');
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ refreshToken: 'memory-refresh' });
  });
  it('rotates an expired waiting credential without losing its account binding', async () => {
    const expired = { ...credentials('WAITING_FOR_PARENT'), accessToken: 'fixture.' + btoa(JSON.stringify({
      sub: 'teen-one', sid: 'session-one', email: 'teen@example.test', exp: 1,
    })) + '.fixture' };
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(expired))
      .mockResolvedValueOnce(Response.json(credentials('WAITING_FOR_PARENT')));
    vi.stubGlobal('fetch', fetch);
    const session = new MemberSession({ origin: 'https://identity.example', platform: 'mobile', changed() {} });
    await session.verify('teen@example.test', '123456');
    expect(await session.guardianAccess()).toBe(credentials('WAITING_FOR_PARENT').accessToken);
    expect(session.waitingForParent).toBe(true);
    expect(session.identity).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('rejects a waiting-session rotation when the shared cookie changed accounts', async () => {
    const expired = { ...credentials('WAITING_FOR_PARENT'), accessToken: 'fixture.' + btoa(JSON.stringify({
      sub: 'teen-one', sid: 'session-one', email: 'teen@example.test', exp: 1,
    })) + '.fixture' };
    const otherAccount = { ...credentials('ACTIVE'), accessToken: 'fixture.' + btoa(JSON.stringify({
      sub: 'someone-else', sid: 'session-two', email: 'other@example.test', exp: Math.floor(Date.now() / 1000) + 300,
    })) + '.fixture' };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(expired))
      .mockResolvedValueOnce(Response.json(otherAccount)));
    const session = new MemberSession({ origin: 'https://identity.example', platform: 'web', changed() {} });
    await session.verify('teen@example.test', '123456');
    await expect(session.guardianAccess()).rejects.toThrow('Session changed');
    expect(session.waitingForParent).toBe(false);
    expect(session.identity).toBeUndefined();
  });
  it('does not restore over a waiting browser login', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(credentials('WAITING_FOR_PARENT')));
    vi.stubGlobal('fetch', fetch);
    const session = new MemberSession({ origin: 'https://identity.example', platform: 'web', changed() {} });
    await session.verify('teen@example.test', '123456');
    await session.restore();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(session.waitingForParent).toBe(true);
  });
  it('clears waiting state when refresh is denied', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(credentials('WAITING_FOR_PARENT')))
      .mockResolvedValueOnce(new Response(null, { status: 401 })));
    const session = new MemberSession({ origin: 'https://identity.example', platform: 'mobile', changed() {} });
    await session.verify('teen@example.test', '123456');
    await expect(session.refresh()).rejects.toMatchObject({ status: 401 });
    expect(session.waitingForParent).toBe(false);
  });
  it('does not return an active credential when refresh demotes the session to waiting', async () => {
    const expired = { ...credentials('ACTIVE'), accessToken: 'fixture.' + btoa(JSON.stringify({ sub: 'teen-one', sid: 'session-one', email: 'teen@example.test', exp: 1 })) + '.fixture' };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(expired))
      .mockResolvedValueOnce(Response.json(credentials('WAITING_FOR_PARENT'))));
    const session = new MemberSession({ origin: 'https://identity.example', platform: 'mobile', changed() {} });
    await session.verify('teen@example.test', '123456');
    await expect(session.access()).rejects.toMatchObject({ code: 'PARENT_APPROVAL_REQUIRED' });
    expect(session.identity).toBeUndefined();
    expect(session.waitingForParent).toBe(true);
  });
});
