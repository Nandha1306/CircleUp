import { afterEach, describe, expect, it, vi } from 'vitest';
import { createService } from '../packages/server/index.js';
import { register } from '../services/media/src/routes.js';
import { assertLocalDemo, demoAccess, demoGroup, demoToken } from '../services/media/src/demo.js';
import { MediaError, type ReservationStore } from '../services/media/src/reservations.js';

afterEach(() => vi.unstubAllEnvs());

async function setup() {
  vi.stubEnv('CIRCLEUP_LOCAL', '1');
  vi.stubEnv('NODE_ENV', 'test');
  const reserve = vi.fn().mockResolvedValue({ photoId: 'fixture' });
  const ready = vi.fn().mockResolvedValue(undefined);
  const access = { ...demoAccess };
  const app = createService('media', (app) => register(app, {
    store: { reserve, ready } as unknown as ReservationStore, access,
  }));
  return { app, reserve, ready, access };
}

describe('Media reservation boundary', () => {
  it.each([
    [{ bytes: 1, contentType: 'image/gif' }, 415],
    [{ bytes: 1 }, 400],
    [{ bytes: 0, contentType: 'image/jpeg' }, 400],
    [{ bytes: '1', contentType: 'image/jpeg' }, 400],
    [{ bytes: 1.5, contentType: 'image/jpeg' }, 400],
    [{ bytes: 1, contentType: 'image/jpeg', extra: true }, 400],
    [{ bytes: 1, contentType: 'image/jpeg', caption: '' }, 400],
    [{ bytes: 1, contentType: 'image/jpeg', caption: 'x'.repeat(201) }, 400],
  ])('rejects invalid photo input %#', async (payload, status) => {
    const { app, reserve } = await setup();
    try {
      const res = await app.inject({ method: 'POST', url: `/v1/groups/${demoGroup}/photos`,
        headers: { authorization: `Bearer ${demoToken}`, 'idempotency-key': 'test-valid-key-0001' }, payload });
      expect(res.statusCode).toBe(status);
      expect(res.headers['content-type']).toContain('application/problem+json');
      expect(reserve).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('denies missing credentials, non-members, malformed IDs and missing idempotency keys', async () => {
    const { app, reserve } = await setup();
    try {
      for (const [group, headers, status] of [
        [demoGroup, { 'idempotency-key': 'test-valid-key-0001' }, 401],
        ['00000000-0000-4000-8000-000000000099', { authorization: `Bearer ${demoToken}`, 'idempotency-key': 'test-valid-key-0001' }, 403],
        ['invalid', { authorization: `Bearer ${demoToken}`, 'idempotency-key': 'test-valid-key-0001' }, 400],
        [demoGroup, { authorization: `Bearer ${demoToken}` }, 400],
      ] as const) {
        const res = await app.inject({ method: 'POST', url: `/v1/groups/${group}/photos`, headers,
          payload: { bytes: 1, contentType: 'image/jpeg' } });
        expect(res.statusCode).toBe(status);
      }
      expect(reserve).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('fails closed if authorization/policy throws, and never exposes the underlying error', async () => {
    const { app, reserve, access } = await setup();
    access.authorize = vi.fn().mockRejectedValue(new Error('private connection details'));
    try {
      const res = await app.inject({ method: 'POST', url: `/v1/groups/${demoGroup}/photos`,
        headers: { authorization: `Bearer ${demoToken}`, 'idempotency-key': 'test-valid-key-0001' },
        payload: { bytes: 1, contentType: 'image/jpeg' } });
      expect(res.statusCode).toBe(503);
      expect(res.body).not.toContain('private connection');
      expect(reserve).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('passes the current policy to the store and returns its result', async () => {
    const { app, reserve } = await setup();
    try {
      const request = { method: 'POST' as const, url: `/v1/groups/${demoGroup}/photos`,
        headers: { authorization: `Bearer ${demoToken}`, 'idempotency-key': 'test-valid-key-0001' },
        payload: { bytes: 1, contentType: 'image/jpeg' } };
      expect((await app.inject(request)).statusCode).toBe(201);
      expect(reserve).toHaveBeenCalledWith(expect.any(String), demoGroup, 'test-valid-key-0001', request.payload,
        { imageMaxBytes: 10_000_000, groupStorageMaxBytes: 20_000_000 });
      reserve.mockRejectedValue(new MediaError(409, 'QUOTA_EXCEEDED', 'Group storage quota exceeded'));
      expect((await app.inject(request)).json().code).toBe('QUOTA_EXCEEDED');
    } finally { await app.close(); }
  });

  it('reports database readiness failures', async () => {
    const { app, ready } = await setup();
    try {
      expect((await app.inject('/readyz')).statusCode).toBe(200);
      ready.mockRejectedValue(new Error('unavailable'));
      expect((await app.inject('/readyz')).statusCode).toBe(503);
      expect((await app.inject('/healthz')).statusCode).toBe(200);
    } finally { await app.close(); }
  });

  it('refuses demo adapters outside local development', () => {
    vi.stubEnv('CIRCLEUP_LOCAL', '0');
    expect(assertLocalDemo).toThrow();
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('NODE_ENV', 'production');
    expect(assertLocalDemo).toThrow();
  });
});
