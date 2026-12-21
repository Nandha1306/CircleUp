import { expect, it, vi } from 'vitest';
import { controllerMemberSession } from '../apps/mobile/features/shell/member-session';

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
