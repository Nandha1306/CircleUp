import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localCertificates } from '../scripts/local/certificates.js';
import { startLocalProviders } from '../scripts/local/providers.js';

const directories: string[] = [];
const names = [
  'ca-key.pem', 'ca.pem',
  ...['server', 'groups', 'events', 'location', 'notifications', 'other']
    .flatMap(name => [`${name}-key.pem`, `${name}.pem`]),
];

function directory() {
  const path = mkdtempSync(join(tmpdir(), 'circleup-cert-reuse-test-'));
  directories.push(path);
  return path;
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe('local TLS certificate reuse', () => {
  // Windows OpenSSL generates real RSA service keys; full-suite CPU load can exceed Vitest's default.
  it('reads the original CA and service certificates without changing any bytes', () => {
    const path = directory();
    const generated = localCertificates(path);
    const before = new Map(names.map(name => [name, readFileSync(join(path, name))]));
    const reused = localCertificates(path, true);

    expect(reused.directory).toBe(path);
    for (const name of names) expect(reused.read(name)).toEqual(before.get(name));
    expect(reused.groupsFingerprint).toBe(generated.groupsFingerprint);
    expect(reused.eventsFingerprint).toBe(generated.eventsFingerprint);
    expect(reused.locationFingerprint).toBe(generated.locationFingerprint);
    expect(reused.notificationsFingerprint).toBe(generated.notificationsFingerprint);
  }, 30_000);

  it('fails closed for a missing certificate set or a certificate/key mismatch', () => {
    expect(() => localCertificates(directory(), true)).toThrow('missing, invalid, mismatched, or expired');

    const path = directory();
    localCertificates(path);
    writeFileSync(join(path, 'groups-key.pem'), readFileSync(join(path, 'server-key.pem')));
    expect(() => localCertificates(path, true)).toThrow('missing, invalid, mismatched, or expired');
  }, 30_000);

  it('keeps provider production and USB reuse guards ahead of all setup', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('CIRCLEUP_ANDROID_USB', '1');
    await expect(startLocalProviders({ reuseCertificateDirectory: directory() }))
      .rejects.toThrow('Local providers cannot run in production');

    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('CIRCLEUP_ANDROID_USB', '0');
    await expect(startLocalProviders({ reuseCertificateDirectory: directory() }))
      .rejects.toThrow('Certificate reuse requires the local Android USB mode');
  });
});
