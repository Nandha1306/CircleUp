import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGuardianApi } from '../packages/member-ui/guardians.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('guardian client transport', () => {
  it('uses browser cookies without a bearer credential and refreshes after ACTIVE check', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        Response.json({ accountState: 'ACTIVE', guardians: [], requests: [], children: [] }),
      );

    vi.stubGlobal('fetch', fetch);
    const refresh = vi.fn();

    const api = createGuardianApi({
      origin: 'https://identity.example',
      platform: 'web',
      access: async () => 'access-secret',
      refresh,
    });

    await api.checkApproval();
    expect(refresh).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][0]).toBe('https://identity.example/v1/auth/guardianship');
    expect(fetch.mock.calls[0][1].credentials).toBe('include');
    expect(fetch.mock.calls[0][1].headers.Authorization).toBeUndefined();
  });

  it('uses bearer transport on mobile and never puts credentials in a URL', async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        Response.json({ id: 'link-one', status: 'PENDING', createdAt: '2026-01-01' }),
      );

    vi.stubGlobal('fetch', fetch);

    const api = createGuardianApi({
      origin: 'https://identity.example',
      platform: 'mobile',
      access: async () => 'access-secret',
      refresh: async () => {},
    });

    await api.request('parent@example.test');
    expect(fetch.mock.calls[0][0]).toBe('https://identity.example/v1/auth/guardian-links');
    expect(fetch.mock.calls[0][1].credentials).toBe('omit');
    expect(fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer access-secret');
    expect(fetch.mock.calls[0][1].body).toBe(JSON.stringify({ email: 'parent@example.test' }));
  });

  it('sends a handover for one link and accepts answers with the handover fields', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const other = '00000000-0000-4000-8000-000000000002';
    const base = { id, status: 'ACTIVE', createdAt: '2026-12-24T00:00:00.000Z' };
    const overview = {
      accountState: 'ACTIVE',
      guardians: [{ ...base, email: 'parent@example.test', replacesId: other }],
      requests: [],
      children: [
        {
          ...base,
          child: { id: other, displayName: 'Mia', email: 'teen@example.test' },
          replacement: { id: other, email: 'next@example.test', expiresAt: '2026-12-31T00:00:00.000Z' },
        },
      ],
    };
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(overview));
    vi.stubGlobal('fetch', fetch);

    const api = createGuardianApi({
      origin: '',
      platform: 'web',
      access: async () => 'token',
      refresh: async () => {},
    });

    expect(await api.overview()).toEqual(overview);

    fetch.mockResolvedValueOnce(Response.json({ ...base, status: 'PENDING' }, { status: 201 }));
    await api.replace(id, 'next@example.test');
    expect(fetch.mock.calls[1][0]).toBe(`/v1/auth/guardian-links/${id}/replacement`);
    expect(fetch.mock.calls[1][1].method).toBe('POST');
    expect(fetch.mock.calls[1][1].body).toBe(JSON.stringify({ email: 'next@example.test' }));

    for (const broken of [
      { ...overview, guardians: [{ ...overview.guardians[0], replacesId: 'x' }] },
      { ...overview, children: [{ ...overview.children[0], replacement: null }] },
      { ...overview, children: [{ ...overview.children[0], replacement: { id: other } }] },
    ]) {
      fetch.mockResolvedValueOnce(Response.json(broken));
      await expect(api.overview()).rejects.toThrow('Invalid parent-link response');
    }
  });

  it('reads Identity problem codes and ignores a stale unauthorized response', async () => {
    let current = true;
    const unauthorized = vi.fn();

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ code: 'OWN_EMAIL', status: 400 }, { status: 400 })),
    );

    const api = createGuardianApi({
      origin: 'https://identity.example',
      platform: 'web',
      access: async () => 'token',
      refresh: async () => {},
      current: () => current,
      unauthorized,
    });

    await expect(api.request('same@example.test')).rejects.toMatchObject({ code: 'OWN_EMAIL' });
    expect(unauthorized).not.toHaveBeenCalled();
    current = false;

    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ code: 'INVALID_SESSION', status: 401 }, { status: 401 }),
        ),
    );

    const staleApi = createGuardianApi({
      origin: 'https://identity.example',
      platform: 'web',
      access: async () => 'token',
      refresh: async () => {},
      current: () => current,
      unauthorized,
    });

    await expect(staleApi.request('parent@example.test')).rejects.toThrow('Session changed');
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it('rejects malformed overview data', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ accountState: 'ACTIVE', guardians: 'bad', requests: [], children: [] }),
        ),
    );

    const api = createGuardianApi({
      origin: 'https://identity.example',
      platform: 'web',
      access: async () => 'token',
      refresh: async () => {},
    });

    await expect(api.overview()).rejects.toThrow('Invalid parent-link response');
  });

  it('does not allow malformed child identity to become a consent prompt', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          accountState: 'ACTIVE',
          guardians: [],
          children: [],
          requests: [
            {
              id: '00000000-0000-4000-8000-000000000001',
              status: 'PENDING',
              createdAt: '2026-12-24T00:00:00.000Z',
              child: { displayName: {}, email: 'teen@example.test' },
            },
          ],
        }),
      ),
    );

    const api = createGuardianApi({
      origin: '',
      platform: 'web',
      access: async () => 'token',
      refresh: async () => {},
    });

    await expect(api.overview()).rejects.toThrow('Invalid parent-link response');
  });

  it('bounds a stalled fetch and discards a late unauthorized result from an old account', async () => {
    vi.useFakeTimers();

    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () =>
              reject(new DOMException('Synthetic abort', 'AbortError')),
            );
          }),
      ),
    );

    const api = createGuardianApi({
      origin: '',
      platform: 'web',
      access: async () => 'token',
      refresh: async () => {},
    });

    const pending = api.overview();
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(8000);
    await rejected;
    vi.useRealTimers();

    let current = true;
    const unauthorized = vi.fn();
    let finish!: (response: Response) => void;

    const send = vi.fn(
      () =>
        new Promise<Response>(resolve => {
          finish = resolve;
        }),
    );

    vi.stubGlobal('fetch', send);

    const oldApi = createGuardianApi({
      origin: '',
      platform: 'web',
      access: async () => 'old',
      refresh: async () => {},
      current: () => current,
      unauthorized,
    });

    const request = oldApi.overview();
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    current = false;
    finish(Response.json({ code: 'INVALID_SESSION' }, { status: 401 }));
    await expect(request).rejects.toMatchObject({ status: 401 });
    expect(unauthorized).not.toHaveBeenCalled();
  });
});
