import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearSession, setSession } from '../packages/browser/api';
import { savePolicyVersion, type View } from '../apps/admin/features/policies/Editor';
import { saveRegionName } from '../apps/admin/features/regions/Regions';

afterEach(() => {
  clearSession();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('region catalog and scoped policy saves', () => {
  it('sends region names and region policies to separate APIs with separate payloads', async () => {
    const requests: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), init });
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
    setSession({ accessToken: 'admin-test-token', tokenType: 'Bearer', expiresIn: 600 });

    await saveRegionName('IN', ' India ');
    const view: View = {
      scope: { type: 'region', id: 'IN' },
      version: 'v3',
      values: { registrationAgeMin: 13, registrationAgeMax: 90 },
    };
    await savePolicyVersion('identity', view, 'Review age limit');

    expect(requests.map(request => [request.url, request.init?.method])).toEqual([
      ['/v1/admin/regions/IN', 'PUT'],
      ['/v1/admin/policies/identity', 'PUT'],
    ]);
    expect(JSON.parse(String(requests[0].init?.body))).toEqual({ name: 'India' });
    expect(JSON.parse(String(requests[1].init?.body))).toEqual({
      scope: { type: 'region', id: 'IN' },
      expectedVersion: 'v3',
      values: { registrationAgeMin: 13, registrationAgeMax: 90 },
      reason: 'Review age limit',
    });
  });
});
