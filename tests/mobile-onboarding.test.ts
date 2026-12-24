import { describe, expect, it, vi } from 'vitest';
import { createMobileApi } from '../apps/mobile/features/auth/api';
import { LoginController } from '../apps/mobile/features/auth/controller';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const session = { accessToken: 'access-test-only', refreshToken: 'refresh-test-only-1234', expiresIn: 900, tokenType: 'Bearer' };
const profile = { displayName: ' Ana ', dateOfBirth: '2000-02-29', region: 'IN', consentVersion: 'v1' };
const bodyAt = (transport: ReturnType<typeof vi.fn<typeof fetch>>, index: number) =>
  JSON.parse(transport.mock.calls[index][1]!.body as string);

describe('Mobile onboarding recovery', () => {
  it('collects a profile after a verified code and retries with explicit registration data', async () => {
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ accepted: true }, 202))
      .mockResolvedValueOnce(json({ code: 'PROFILE_REQUIRED', detail: 'private diagnostic' }, 400))
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ items: [] }));
    const controller = new LoginController(createMobileApi('https://api.example.org/v1', transport));
    await controller.requestCode('ana@example.org');
    await controller.verify('123456');
    expect(controller.state).toMatchObject({ screen: 'email', signupRequired: true });
    expect(controller.state.error).toContain('consent');
    expect(JSON.stringify(controller.state)).not.toMatch(/123456|private diagnostic/);
    await controller.completeRegistration({ ...profile, consentVersion: '' });
    expect(transport).toHaveBeenCalledTimes(2);
    await controller.completeRegistration(profile);
    expect(bodyAt(transport, 2)).toEqual({
      email: 'ana@example.org', code: '123456', admin: false, profile: { ...profile, displayName: 'Ana' },
    });
    expect(controller.state).toMatchObject({ screen: 'groups', busy: false });
    expect(JSON.stringify(controller.state)).not.toMatch(/123456|access-test-only|refresh-test-only/);
  });

  it('lets the user correct an age-policy rejection without losing the challenge', async () => {
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ accepted: true }, 202))
      .mockResolvedValueOnce(json({ code: 'AGE_OUTSIDE_POLICY', detail: 'private age' }, 403))
      .mockResolvedValueOnce(json({ code: 'INVALID_DATE_OF_BIRTH' }, 400))
      .mockResolvedValueOnce(json({ ...session, accountState: 'WAITING_FOR_PARENT' }));
    const controller = new LoginController(createMobileApi('https://api.example.org/v1', transport));
    await controller.requestCode('ana@example.org', profile);
    await controller.verify('123456');
    expect(controller.state).toMatchObject({ screen: 'email', signupRequired: true });
    expect(controller.state.error).toContain('age policy');
    await controller.completeRegistration(profile);
    expect(controller.state.error).toContain('YYYY-MM-DD');
    await controller.completeRegistration(profile);
    expect(controller.state).toMatchObject({ screen: 'waiting', groups: [], busy: false });
    await controller.loadGroups();
    expect(transport).toHaveBeenCalledTimes(4);
  });

  it('rejects oversized emails, whitespace names and invalid dates before network access', async () => {
    const transport = vi.fn<typeof fetch>();
    const controller = new LoginController(createMobileApi('https://api.example.org/v1', transport),
      () => Date.UTC(2026, 11, 19));
    await controller.requestCode('a'.repeat(250) + '@example.org');
    for (const invalid of [
      { ...profile, displayName: '  ' },
      { ...profile, dateOfBirth: '2001-02-29' },
      { ...profile, dateOfBirth: '2027-01-01' },
      { ...profile, dateOfBirth: '0000-01-01' },
      { ...profile, region: 'in' },
    ]) await controller.requestCode('ana@example.org', invalid);
    expect(transport).not.toHaveBeenCalled();
  });

  it('keeps ordinary OTP failures on the code screen and hides untrusted errors', async () => {
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ accepted: true }, 202))
      .mockResolvedValueOnce(json({ code: 'INVALID_OTP', detail: 'secret' }, 401))
      .mockResolvedValueOnce(json({ code: 'UNKNOWN', detail: 'secret' }, 403))
      .mockResolvedValueOnce(json({ code: 'PROFILE_REQUIRED' }, 400));
    const controller = new LoginController(createMobileApi('https://api.example.org/v1', transport));
    await controller.requestCode('ana@example.org', profile);
    await controller.verify('123456');
    expect(controller.state).toMatchObject({ screen: 'code', error: expect.stringContaining('invalid') });
    await controller.verify('123456');
    expect(controller.state.error).not.toContain('secret');
    expect(controller.state.screen).toBe('code');
    await controller.verify('123456');
    expect(bodyAt(transport, 3).profile).toEqual({ ...profile, displayName: 'Ana' });
    controller.editEmail();
    await controller.completeRegistration(profile);
    expect(transport).toHaveBeenCalledTimes(4);
  });
});

describe('Recovery cleanup', () => {
  it('returns an expired recovery challenge to code entry and permits resend after cooldown', async () => {
    let now = Date.UTC(2026, 11, 19);
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ accepted: true }, 202))
      .mockResolvedValueOnce(json({ code: 'PROFILE_REQUIRED' }, 400))
      .mockResolvedValueOnce(json({ code: 'INVALID_OTP' }, 401))
      .mockResolvedValueOnce(json({ accepted: true }, 202))
      .mockResolvedValueOnce(json(session))
      .mockResolvedValueOnce(json({ items: [] }));
    const controller = new LoginController(createMobileApi('https://api.example.org/v1', transport), () => now);
    await controller.requestCode('ana@example.org');
    await controller.verify('123456');
    await controller.completeRegistration(profile);
    expect(controller.state).toMatchObject({ screen: 'code', error: expect.stringContaining('invalid') });
    now += 60_001;
    await controller.resend();
    await controller.verify('654321');
    expect(bodyAt(transport, 4)).toMatchObject({ code: '654321', profile: { ...profile, displayName: 'Ana' } });
    expect(controller.state.screen).toBe('groups');
  });

  it.each(['edit', 'logout'] as const)('discards the private challenge on %s', async action => {
    const transport = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(json({ accepted: true }, 202))
      .mockResolvedValueOnce(json({ code: 'PROFILE_REQUIRED' }, 400));
    const controller = new LoginController(createMobileApi('https://api.example.org/v1', transport));
    await controller.requestCode('ana@example.org');
    await controller.verify('123456');
    if (action === 'edit') controller.editEmail();
    else await controller.logout();
    await controller.completeRegistration(profile);
    expect(transport).toHaveBeenCalledTimes(2);
    expect(controller.state.screen).toBe('email');
    expect(controller.state.signupRequired).toBeFalsy();
  });

  it('treats inherited property names as unknown error codes', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(json({ code: 'constructor', detail: 'secret' }, 400));
    const controller = new LoginController(createMobileApi('https://api.example.org/v1', transport));
    await controller.requestCode('ana@example.org');
    expect(controller.state.error).toBe('Check the details you entered and try again.');
  });
});

