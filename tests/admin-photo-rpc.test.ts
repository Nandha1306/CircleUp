import { copyFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { localCertificates } from '../scripts/local/certificates.js';
import { startPhotoRpc } from '../services/admin/src/photo-rpc.js';
import { GrpcPhotoPreviews } from '../services/media/src/photo-preview-grpc.js';

afterEach(() => vi.unstubAllEnvs());

it('answers only the allowed Media certificate and never turns a failure into a yes', async () => {
  const certificates = localCertificates();
  const { directory } = certificates;
  const file = (name: string) => join(directory, name);
  copyFileSync(file('server-key.pem'), file('key.pem'));
  copyFileSync(file('server.pem'), file('cert.pem'));

  vi.stubEnv('CIRCLEUP_LOCAL', '1');
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('ADMIN_PHOTO_PREVIEW_TLS_DIR', directory);
  vi.stubEnv('ADMIN_PHOTO_PREVIEW_CLIENT_FINGERPRINTS', 'malformed');
  const record = vi.fn(async () => true);
  await expect(startPhotoRpc(record, 0)).rejects.toThrow('Invalid ADMIN_PHOTO_PREVIEW_CLIENT_FINGERPRINTS');

  vi.stubEnv('ADMIN_PHOTO_PREVIEW_CLIENT_FINGERPRINTS', certificates.groupsFingerprint);
  const { server, port } = await startPhotoRpc(record, 0);
  const client = (name: string) =>
    new GrpcPhotoPreviews({
      address: 'localhost:' + port,
      caPath: file('ca.pem'),
      certPath: file(name + '.pem'),
      keyPath: file(name + '-key.pem'),
    });
  const media = client('groups');
  const other = client('other');
  const [admin, photo] = [randomUUID(), randomUUID()];

  try {
    expect(await media.record(admin, photo)).toBe(true);
    expect(record).toHaveBeenCalledWith(admin, photo);

    await expect(other.record(admin, photo)).rejects.toMatchObject({ status: 503 });
    await expect(media.record(admin, 'bad')).rejects.toMatchObject({ status: 503 });
    expect(record).toHaveBeenCalledTimes(1);

    record.mockResolvedValueOnce(false);
    expect(await media.record(admin, photo)).toBe(false);
    record.mockRejectedValueOnce(new Error('database down'));
    await expect(media.record(admin, photo)).rejects.toMatchObject({ status: 503 });

    server.forceShutdown();
    await expect(media.record(admin, photo)).rejects.toMatchObject({ status: 503 });
  } finally {
    media.close();
    other.close();
    server.forceShutdown();
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);
