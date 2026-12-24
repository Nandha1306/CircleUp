import { afterEach, expect, it, vi } from 'vitest';
import { controllerMemberSession } from '../apps/mobile/features/shell/member-session';

afterEach(() => vi.unstubAllGlobals());

it('shares the existing mobile login and reads its current token for every feature request', async () => {
  const claims = { sub: 'member', sid: 'login', email: 'member@example.test', exp: 2000000000 };
  const token = 'fixture.' + btoa(JSON.stringify(claims)) + '.fixture';
  const controller = { accessToken: vi.fn().mockResolvedValueOnce(token).mockResolvedValueOnce('rotated') };
  const member = await controllerMemberSession(controller);
  expect(member.identity?.userId).toBe('member');
  expect(await member.access()).toBe('rotated');
  const abort = new AbortController(); abort.abort();
  await expect(member.access(abort.signal)).rejects.toThrow('cancelled');
  expect(controller.accessToken).toHaveBeenCalledTimes(2);
});

it('uses the mobile credential for parent decisions and rejects an account replacement', async () => {
  const claims = { sub: 'parent', sid: 'login', email: 'pavi@example.test', exp: 2000000000 };
  const token = 'fixture.' + btoa(JSON.stringify(claims)) + '.fixture';
  const controller = { accessToken: vi.fn().mockResolvedValue(token) };
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetch);

  const member = await controllerMemberSession(controller, 'https://mobile.example/v1');
  await member.answerChild('request-one', 'accept');

  const [url, request] = fetch.mock.calls[0];
  expect(url).toBe('https://mobile.example/v1/auth/guardian-links/request-one/decision');
  expect(request.credentials).toBe('omit');
  expect(request.headers.Authorization).toBe('Bearer ' + token);
  expect(JSON.parse(request.body)).toEqual({ decision: 'accept', consentVersion: 'v1' });

  controller.accessToken.mockResolvedValue(
    'fixture.' + btoa(JSON.stringify({ ...claims, sid: 'another-login' })) + '.fixture',
  );
  await expect(member.endLink('request-one')).rejects.toThrow('Session changed');
  expect(fetch).toHaveBeenCalledTimes(1);
});
