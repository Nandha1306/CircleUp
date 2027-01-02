import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { createService } from '../packages/server/index.js';
import { register } from '../services/media/src/routes.js';
import { assertLocalDemo, demoAccess, demoGroup, demoToken } from '../services/media/src/demo.js';
import { MediaError, type ReservationStore } from '../services/media/src/reservations.js';
import type { PolicyStore } from '../services/media/src/policies.js';
import { peerCall } from '../services/media/src/access.js';
import type { UploadStore } from '../services/media/src/uploads.js';

afterEach(() => vi.unstubAllEnvs());

async function setup() {
  vi.stubEnv('CIRCLEUP_LOCAL', '1');
  vi.stubEnv('NODE_ENV', 'test');
  const reserve = vi.fn().mockResolvedValue({ photoId: 'fixture' });
  const ready = vi.fn().mockResolvedValue(undefined);
  const access = { ...demoAccess };
  const read = vi.fn().mockResolvedValue({ scope: { type: 'global' }, version: 'v1', values: { enabled: false, imageMaxBytes: 10, groupStorageMaxBytes: 20 } });
  const update = vi.fn().mockResolvedValue({ version: 'v2' });
  const app = createService('media', (app) => register(app, {
    store: { reserve, ready } as unknown as ReservationStore, access,
    policies: { read, update } as unknown as PolicyStore,
    uploads: { ready: async () => {} } as UploadStore,
  }));
  return { app, reserve, ready, access, read, update };
}

describe('Media reservation boundary', () => {
  it('checks media availability using member scope even when features are disabled', async () => {
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    const client = { query: vi.fn().mockResolvedValue({ rows: [] }), release: vi.fn() };
    const pool = { connect: async () => client } as unknown as Pool;
    const effective = vi.fn().mockResolvedValue({ enabled: false });
    const access = { ...demoAccess };
    const app = createService('media', instance => register(instance, {
      pool, access,
      policies: { effective } as unknown as PolicyStore,
      store: {} as ReservationStore,
    }));
    const request = (groupId = demoGroup) => app.inject({
      url: `/v1/groups/${groupId}/media/availability`,
      headers: { authorization: `Bearer ${demoToken}` },
    });

    try {
      expect((await request()).json()).toEqual({ enabled: false });
      effective.mockResolvedValue({ enabled: true });
      expect((await request()).json()).toEqual({ enabled: true });
      expect(effective).toHaveBeenCalledWith(client, { region: 'IN' });
      access.membership = vi.fn().mockResolvedValue({
        active: true, role: 'member', region: 'IN', groupFeaturesAvailable: false,
      });
      expect((await request()).json()).toEqual({ enabled: false });
      access.membership = vi.fn().mockResolvedValue({ active: false });
      expect((await request()).statusCode).toBe(404);
      expect((await request('wrong')).statusCode).toBe(400);
      expect((await app.inject(`/v1/groups/${demoGroup}/media/availability`)).statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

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
        ['00000000-0000-4000-8000-000000000099', { authorization: `Bearer ${demoToken}`, 'idempotency-key': 'test-valid-key-0001' }, 404],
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
    access.membership = vi.fn().mockRejectedValue(new Error('private connection details'));
    try {
      const res = await app.inject({ method: 'POST', url: `/v1/groups/${demoGroup}/photos`,
        headers: { authorization: `Bearer ${demoToken}`, 'idempotency-key': 'test-valid-key-0001' },
        payload: { bytes: 1, contentType: 'image/jpeg' } });
      expect(res.statusCode).toBe(503);
      expect(res.body).not.toContain('private connection');
      expect(reserve).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('passes trusted membership context to the store instead of fixture policy', async () => {
    const { app, reserve } = await setup();
    try {
      const request = { method: 'POST' as const, url: `/v1/groups/${demoGroup}/photos`,
        headers: { authorization: `Bearer ${demoToken}`, 'idempotency-key': 'test-valid-key-0001' },
        payload: { bytes: 1, contentType: 'image/jpeg' } };
      expect((await app.inject(request)).statusCode).toBe(201);
      expect(reserve).toHaveBeenCalledWith(expect.any(String), demoGroup, 'test-valid-key-0001', request.payload,
        { region: 'IN' });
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

  it('bounds a peer that never responds', async () => {
    await expect(peerCall(() => new Promise(() => {}), 10)).rejects.toMatchObject({ status: 503 });
  });

  it('rejects malformed and unavailable membership decisions before reserving', async () => {
    const { app, reserve, access } = await setup();
    try {
      for (const [membership, status] of [
        [{ active: false, role: 'member', region: 'IN', groupFeaturesAvailable: true }, 404],
        [{ active: true, role: 'member', region: 'IN', groupFeaturesAvailable: false }, 403],
        [{ active: true, role: 'member', region: '', groupFeaturesAvailable: true }, 503],
      ] as const) {
        access.membership = vi.fn().mockResolvedValue(membership);
        expect((await app.inject({ method: 'POST', url: `/v1/groups/${demoGroup}/photos`,
          headers: { authorization: `Bearer ${demoToken}`, 'idempotency-key': 'test-valid-key-0001' },
          payload: { bytes: 1, contentType: 'image/jpeg' } })).statusCode).toBe(status);
      }
      expect(reserve).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('checks admin scope on every policy read/write, including retries', async () => {
    const { app, read, update, access } = await setup();
    const payload = { scope: { type: 'global' }, expectedVersion: 'v1',
      values: { enabled: true, imageMaxBytes: 10, groupStorageMaxBytes: 20 }, reason: 'Test limits' };
    try {
      expect((await app.inject('/v1/admin/policies/media?scopeType=global')).statusCode).toBe(401);
      expect((await app.inject({ url: '/v1/admin/policies/media?scopeType=global',
        headers: { authorization: `Bearer ${demoToken}` } })).statusCode).toBe(403);
      access.authorizeAdmin = vi.fn().mockResolvedValue(undefined);
      const headers = { authorization: `Bearer ${demoToken}`, 'idempotency-key': 'policy-edit-key-0001' };
      expect((await app.inject({ url: '/v1/admin/policies/media?scopeType=global', headers })).statusCode).toBe(200);
      expect(read).toHaveBeenCalledWith({ type: 'global' });
      expect((await app.inject({ method: 'PUT', url: '/v1/admin/policies/media', headers, payload })).statusCode).toBe(200);
      expect(update).toHaveBeenCalledTimes(1);
      access.authorizeAdmin = vi.fn().mockRejectedValue(new MediaError(403, 'SCOPE_DENIED', 'Scope denied'));
      expect((await app.inject({ method: 'PUT', url: '/v1/admin/policies/media', headers, payload })).statusCode).toBe(403);
      expect(update).toHaveBeenCalledTimes(1);
    } finally { await app.close(); }
  });

  it('rejects invalid policy payloads and missing idempotency keys', async () => {
    const { app, update, access } = await setup();
    access.authorizeAdmin = vi.fn().mockResolvedValue(undefined);
    const payload = { scope: { type: 'global' }, expectedVersion: 'v1',
      values: { enabled: true, imageMaxBytes: 10, groupStorageMaxBytes: 20 }, reason: 'Test limits' };
    try {
      for (const body of [
        { ...payload, extra: true }, { ...payload, reason: ' ' },
        { ...payload, values: { ...payload.values, imageMaxBytes: 0 } },
        { ...payload, values: { ...payload.values, imageMaxBytes: 1.5 } },
        { ...payload, values: { ...payload.values, enabled: 'true' } },
        { ...payload, scope: { type: 'global', id: 'IN' } },
        { ...payload, scope: { type: 'organization', id: 'invalid' } },
      ]) {
        expect((await app.inject({ method: 'PUT', url: '/v1/admin/policies/media',
          headers: { authorization: `Bearer ${demoToken}`, 'idempotency-key': 'policy-edit-key-0001' }, payload: body })).statusCode).toBe(400);
      }
      expect((await app.inject({ method: 'PUT', url: '/v1/admin/policies/media',
        headers: { authorization: `Bearer ${demoToken}` }, payload })).statusCode).toBe(400);
      expect(update).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });
});
