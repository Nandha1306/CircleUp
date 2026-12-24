import { afterEach, expect, it, vi } from 'vitest';
import { api, accessToken, challengeId, feedback, HttpError, clearSession, setSession } from '../packages/browser/api';

afterEach(() => { clearSession(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const login = (accessToken:string) => setSession({accessToken,tokenType:'Bearer',expiresIn:60});

it('shares only the current unexpired browser session with Albums', () => {
  vi.useFakeTimers();
  expect(() => accessToken()).toThrow(HttpError);
  login('first');
  expect(accessToken()).toBe('first');
  login('rotated');
  expect(accessToken()).toBe('rotated');
  vi.advanceTimersByTime(60001);
  expect(() => accessToken()).toThrow(HttpError);
  login('last');
  clearSession();
  expect(() => accessToken()).toThrow(HttpError);
});

it('requires a live authenticator challenge before admin verification', () => {
  expect(() => challengeId({})).toThrow(HttpError);
  const challenge = {method:'totp',challengeId:'fixture',expiresAt:new Date(0).toISOString()};
  expect(() => challengeId(challenge)).toThrow(HttpError);
  expect(challengeId({...challenge,expiresAt:new Date(Date.now()+60000).toISOString()})).toBe('fixture');
});

it('uses the web cookie transport without a body credential',async () => {
  const request = vi.fn().mockResolvedValue(Response.json({expiresIn:900}));
  vi.stubGlobal('fetch',request);
  await api('/auth/session/refresh','POST',{});
  expect(request).toHaveBeenCalledWith('/v1/auth/session/refresh',expect.objectContaining({
    credentials:'same-origin',body:'{}',headers:expect.objectContaining({'X-CircleUp-Client':'web'}),
  }));
});

it('reports a policy conflict without retrying the mutation',async () => {
  const request = vi.fn().mockResolvedValue(new Response(null,{status:409}));
  vi.stubGlobal('fetch',request);
  login('admin');
  const result = await api('/admin/policies/groups','PUT',{expectedVersion:'v1'},'test-key').catch(feedback);
  expect(result).toMatch(/conflict/);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][1].headers['Idempotency-Key']).toBe('test-key');
});

it('rotates bearer credentials and clears them on unauthorized requests',async () => {
  let required = 'first';
  const request = vi.fn(async (_url:string, options:RequestInit) =>
    new Response(null,{status:new Headers(options.headers).get('authorization') === 'Bearer '+required ? 204 : 401}));
  vi.stubGlobal('fetch',request);
  login('first');
  await api('/notifications');
  required = 'second';
  login('second');
  await api('/admin/audit');
  required = 'revoked';
  await expect(api('/notifications')).rejects.toMatchObject({status:401});
  await expect(api('/notifications')).rejects.toMatchObject({status:401});
  expect(request).toHaveBeenCalledTimes(3);
});

it('expires access locally and leaves refresh and logout cookie-only',async () => {
  vi.useFakeTimers();
  const request = vi.fn().mockResolvedValue(new Response(null,{status:204}));
  vi.stubGlobal('fetch',request);
  login('token');
  await api('/auth/session/refresh','POST',{});
  await api('/auth/session','DELETE');
  for (const [,options] of request.mock.calls) expect(options.headers.Authorization).toBeUndefined();
  vi.advanceTimersByTime(60000);
  await expect(api('/notifications')).rejects.toMatchObject({status:401});
  expect(request).toHaveBeenCalledTimes(2);
});

it('does not invalidate rotated access on a previous request’s late 401',async () => {
  const request = vi.fn().mockResolvedValueOnce(new Response(null,{status:401}))
    .mockResolvedValueOnce(new Response(null,{status:204}));
  vi.stubGlobal('fetch',request);
  login('old');
  const late = api('/notifications');
  login('new');
  await expect(late).rejects.toMatchObject({status:401});
  await api('/notifications');
  expect(request.mock.calls[1][1].headers.Authorization).toBe('Bearer new');
});

it('rejects a refresh response after local logout',async () => {
  login('old');
  vi.stubGlobal('fetch',vi.fn().mockResolvedValue(Response.json({accessToken:'late'})));
  const pending = api('/auth/session/refresh','POST',{});
  clearSession();
  await expect(pending).rejects.toMatchObject({status:401});
  await expect(api('/notifications')).rejects.toMatchObject({status:401});
});


it('shares the connected member login with relative API and album calls', async () => {
  const { MemberSession } = await import('../packages/member-ui/session');
  const { bindMemberSession, memberAccessToken } = await import('../packages/browser/api');
  const claims = { sub: 'member', sid: 'session', email: 'member@example.test', exp: Math.floor(Date.now() / 1000) + 300 };
  const token = 'fixture.' + btoa(JSON.stringify(claims)) + '.fixture';
  const request = vi.fn().mockResolvedValueOnce(Response.json({ accessToken: token }))
    .mockResolvedValueOnce(Response.json({ items: [] }));
  vi.stubGlobal('fetch', request);
  const member = new MemberSession({ origin: '', platform: 'web', changed() {} });
  await member.verify('member@example.test', '123456');
  const release = bindMemberSession(member);
  try {
    expect(await memberAccessToken()).toBe(token);
    await api('/notifications');
    expect(request.mock.calls[1]).toEqual(['/v1/notifications', expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer ' + token }),
    })]);
  } finally { release(); member.dispose(); }
});

it('discards a connected page response after its login is disposed', async () => {
  const { MemberSession } = await import('../packages/member-ui/session');
  const { bindMemberSession } = await import('../packages/browser/api');
  const claims = { sub: 'member', sid: 'session', email: 'member@example.test', exp: Math.floor(Date.now() / 1000) + 300 };
  let finish!: (response: Response) => void;
  let started!: () => void;
  const requestStarted = new Promise<void>(resolve => { started = resolve; });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({
    accessToken: 'fixture.' + btoa(JSON.stringify(claims)) + '.fixture',
  })).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; started(); })));
  const member = new MemberSession({ origin: '', platform: 'web', changed() {} });
  await member.verify('member@example.test', '123456');
  const release = bindMemberSession(member);
  try {
    const pending = api('/notifications');
    await requestStarted;
    member.dispose();
    finish(Response.json({ items: [{ title: 'private' }] }));
    await expect(pending).rejects.toMatchObject({ status: 401 });
  } finally { release(); }
});
