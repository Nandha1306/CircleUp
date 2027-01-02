import { describe, expect, it, vi } from 'vitest';
import { createMobileApi, type MobileApi, type Session } from '../apps/mobile/features/auth/api';
import { LoginController } from '../apps/mobile/features/auth/controller';
import { controllerGuardianApi } from '../apps/mobile/features/auth/parent-links';

const waiting: Session = { accessToken: 'waiting-test-token', refreshToken: 'refresh-waiting-test-only',
  tokenType: 'Bearer', expiresIn: 300, accountState: 'WAITING_FOR_PARENT' };
const active: Session = { accessToken: 'active-test-token', refreshToken: 'refresh-active-test-only', tokenType: 'Bearer', expiresIn: 300 };
function fixture() {
  let now = Date.now();
  const api: MobileApi = { requestCode: vi.fn(async () => {}), verify: vi.fn(async () => waiting),
    refresh: vi.fn(async () => active), groups: vi.fn(async () => ({ items: [] })), logout: vi.fn(async () => {}) };
  const controller = new LoginController(api, () => now);
  return { api, controller, advance: () => { now += 301000; } };
}
async function verify(controller: LoginController) {
  await controller.requestCode('teen@example.test');
  await controller.verify('123456');
}

describe('native parent linking', () => {
  it('preserves the account state returned by Identity and rejects an unknown state', async () => {
    const send = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(waiting))
      .mockResolvedValueOnce(Response.json({ ...waiting, accountState: 'unknown' }));
    const api = createMobileApi('https://identity.example/v1', send);
    expect(await api.verify('teen@example.test', '123456')).toEqual(waiting);
    await expect(api.verify('teen@example.test', '123456')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('keeps a waiting teen out of Groups, media and background location', async () => {
    const { api, controller } = fixture();
    await verify(controller);
    expect(controller.state.screen).toBe('waiting');
    expect(api.groups).not.toHaveBeenCalled();
    await expect(controller.accessToken()).rejects.toMatchObject({ code: 'PARENT_APPROVAL_REQUIRED' });
    await expect(controller.locationCredential()).rejects.toMatchObject({ code: 'PARENT_APPROVAL_REQUIRED' });
    expect(await controller.guardianAccess()).toBe(waiting.accessToken);
    await controller.loadGroups();
    expect(api.groups).not.toHaveBeenCalled();
  });

  it('rotates a fresh waiting session after approval before opening Groups', async () => {
    const { api, controller } = fixture();
    await verify(controller);
    await controller.checkParentApproval();
    expect(api.refresh).toHaveBeenCalledWith(waiting.refreshToken);
    expect(controller.state.screen).toBe('groups');
    expect(api.groups).toHaveBeenCalledWith(active.accessToken, undefined);
    expect(await controller.accessToken()).toBe(active.accessToken);
  });

  it('stays waiting if Identity has not approved the account yet', async () => {
    const { api, controller } = fixture();
    vi.mocked(api.refresh).mockResolvedValueOnce({ ...waiting, refreshToken: 'rotated-waiting-test-only' });
    await verify(controller);
    await controller.checkParentApproval();
    expect(controller.state.screen).toBe('waiting');
    expect(api.groups).not.toHaveBeenCalled();
  });

  it('serializes waiting-token renewal for parent-link requests', async () => {
    const { api, controller, advance } = fixture();
    vi.mocked(api.refresh).mockResolvedValueOnce({ ...waiting, refreshToken: 'rotated-waiting-test-only' });
    await verify(controller); advance();
    await Promise.all([controller.guardianAccess(), controller.guardianAccess()]);
    expect(api.refresh).toHaveBeenCalledTimes(1);
    expect(controller.state.screen).toBe('waiting');
  });

  it('discards an approval response if logout wins and permits waiting logout', async () => {
    const { api, controller } = fixture();
    let finish!: (value: Session) => void;
    vi.mocked(api.refresh).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await verify(controller);
    const checking = controller.checkParentApproval();
    await controller.logout();
    finish(active);
    await expect(checking).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
    expect(controller.state.screen).toBe('email');
    expect(api.logout).toHaveBeenCalledWith(waiting.accessToken);
    expect(api.groups).not.toHaveBeenCalled();
  });

  it('sends a parent\'s handover from the phone with the signed-in bearer token', async () => {
    const { api, controller } = fixture();
    vi.mocked(api.verify).mockResolvedValueOnce(active);
    await verify(controller);
    const send = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({}, { status: 201 }));
    try {
      await controllerGuardianApi(controller, 'https://identity.example/v1')
        .replace('00000000-0000-4000-8000-000000000001', 'next@example.test');
      expect(send.mock.calls[0][0]).toBe(
        'https://identity.example/v1/auth/guardian-links/00000000-0000-4000-8000-000000000001/replacement');
      expect(send.mock.calls[0][1]).toMatchObject({ method: 'POST', credentials: 'omit',
        headers: { Authorization: `Bearer ${active.accessToken}` } });
    } finally { send.mockRestore(); }
  });

  it('does not let an old parent-link client act on a replacement session', async () => {
    const { controller } = fixture();
    await verify(controller);
    const parentApi = controllerGuardianApi(controller, 'https://identity.example/v1');
    await controller.logout();
    await verify(controller);
    const send = vi.spyOn(globalThis, 'fetch');
    try {
      await expect(parentApi.overview()).rejects.toThrow();
      expect(send).not.toHaveBeenCalled();
      expect(controller.state.screen).toBe('waiting');
    } finally { send.mockRestore(); }
  });
});
