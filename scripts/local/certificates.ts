import { X509Certificate } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

/** Issue disposable CA/server/client certificates through the installed OpenSSL implementation. */
export function localCertificates(
  directory = mkdtempSync(join(tmpdir(), 'circleup-identity-tls-')),
) {
  mkdirSync(directory, { recursive: true });
  const openssl = process.env.OPENSSL_BIN ?? (process.platform === 'win32'
    ? 'C:/Program Files/Git/usr/bin/openssl.exe' : 'openssl');
  const run = (...args: string[]) => execFileSync(openssl, args, {
    cwd: directory,
    stdio: 'pipe',
    env: { ...process.env, PATH: dirname(openssl) + delimiter + process.env.PATH },
  });

  run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-keyout', 'ca-key.pem', '-out', 'ca.pem', '-subj', '/CN=CircleUp local development CA',
    '-addext', 'basicConstraints=critical,CA:TRUE');

  for (const name of ['server', 'groups', 'events', 'location', 'notifications', 'other']) {
    const extensions = name === 'server'
      ? 'subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n'
      : 'extendedKeyUsage=clientAuth\n';
    writeFileSync(join(directory, `${name}.ext`), extensions);
    run('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${name}-key.pem`,
      '-out', `${name}.csr`, '-subj', `/CN=${name}`);
    run('x509', '-req', '-in', `${name}.csr`, '-CA', 'ca.pem', '-CAkey', 'ca-key.pem',
      '-CAcreateserial', '-out', `${name}.pem`, '-days', '1', '-extfile', `${name}.ext`);
  }

  const read = (name: string) => readFileSync(join(directory, name));
  return {
    directory,
    read,
    groupsFingerprint: new X509Certificate(read('groups.pem')).fingerprint256,
    eventsFingerprint: new X509Certificate(read('events.pem')).fingerprint256,
    locationFingerprint: new X509Certificate(read('location.pem')).fingerprint256,
    notificationsFingerprint: new X509Certificate(read('notifications.pem')).fingerprint256,
  };
}
