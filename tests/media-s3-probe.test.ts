import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const storage = vi.hoisted(() => ({
  ready: vi.fn(), put: vi.fn(), read: vi.fn(), remove: vi.fn(), close: vi.fn(),
  constructor: vi.fn(),
}));

vi.mock('../services/media/src/s3-objects.js', () => ({
  S3PrivateObjects: class {
    constructor(options: unknown) { storage.constructor(options); }
    ready = storage.ready;
    put = storage.put;
    read = storage.read;
    remove = storage.remove;
    close = storage.close;
  },
}));

import { runStagingProbe } from '../scripts/media-s3-staging-probe.js';

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('MEDIA_S3_STAGING_PROBE', '1');
  vi.stubEnv('MEDIA_S3_ENDPOINT', 'https://s3.ap-south-1.amazonaws.com');
  vi.stubEnv('MEDIA_S3_BUCKET', 'circleup-media-123');
  vi.stubEnv('AWS_REGION', 'ap-south-1');
});
afterEach(() => vi.unstubAllEnvs());

it('requires opt-in and sanitizes malformed endpoint errors before opening storage', async () => {
  vi.stubEnv('MEDIA_S3_STAGING_PROBE', '0');
  await expect(runStagingProbe()).rejects.toThrow('Probe requires explicit opt-in');
  vi.stubEnv('MEDIA_S3_STAGING_PROBE', '1');
  vi.stubEnv('MEDIA_S3_ENDPOINT', 'https://fixture:secret@localhost:invalid');
  await expect(runStagingProbe()).rejects.toThrow('Probe requires HTTPS endpoint, bucket and region');
  expect(storage.constructor).not.toHaveBeenCalled();
});

it('cleans only the generated key even when the create response is lost', async () => {
  storage.put.mockRejectedValueOnce(new Error('lost response'));
  expect(await runStagingProbe()).toEqual({ ok: false, stage: 'create' });
  const key = storage.put.mock.calls[0][0];
  expect(typeof key === 'string' && /^private\/groups\/[0-9a-f-]{36}\/photos\/[0-9a-f-]{36}\/original$/.test(key)).toBe(true);
  expect(storage.remove).toHaveBeenCalledOnce();
  expect(storage.remove.mock.calls[0][0] === key).toBe(true);
  expect(storage.close).toHaveBeenCalledOnce();
});

it('does not delete when readiness fails', async () => {
  storage.ready.mockRejectedValueOnce({ $metadata: { httpStatusCode: 403, requestId: 'safe-id' } });
  expect(await runStagingProbe()).toEqual({ ok: false, stage: 'readiness', status: 403, requestId: 'safe-id' });
  expect(storage.remove).not.toHaveBeenCalled();
  expect(storage.close).toHaveBeenCalledOnce();
});
