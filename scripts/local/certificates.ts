import { createPrivateKey, X509Certificate } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

/** Issue disposable CA/server/client certificates through the installed OpenSSL implementation. */
export function localCertificates(
  requestedDirectory?: string,
  reuseExisting = false,
) {
  if (reuseExisting && !requestedDirectory) {
    throw new Error('A certificate directory is required for reuse');
  }
  const directory = requestedDirectory ?? mkdtempSync(join(tmpdir(), 'circleup-identity-tls-'));
  if (reuseExisting) {
    const read = (name: string) => readFileSync(join(directory, name));
    try {
      const required = [
        'ca-key.pem', 'ca.pem',
        ...['server', 'groups', 'events', 'location', 'notifications', 'other']
          .flatMap(name => [`${name}-key.pem`, `${name}.pem`]),
      ];
      for (const name of required) read(name);

      const ca = new X509Certificate(read('ca.pem'));
      const now = Date.now();
      const validNow = (certificate: X509Certificate) => {
        const starts = Date.parse(certificate.validFrom);
        const ends = Date.parse(certificate.validTo);
        return Number.isFinite(starts) && Number.isFinite(ends) && starts <= now && now < ends;
      };
      const caKey = createPrivateKey(read('ca-key.pem'));
      if (
        !ca.ca || !validNow(ca) || ca.issuer !== ca.subject || !ca.verify(ca.publicKey) ||
        !ca.checkPrivateKey(caKey)
      ) throw new Error('certificate validation failed');

      for (const name of ['server', 'groups', 'events', 'location', 'notifications', 'other']) {
        const leaf = new X509Certificate(read(`${name}.pem`));
        if (
          leaf.ca || !validNow(leaf) || leaf.issuer !== ca.subject || !leaf.verify(ca.publicKey) ||
          !leaf.checkPrivateKey(createPrivateKey(read(`${name}-key.pem`)))
        ) throw new Error('certificate validation failed');
        if (name === 'server' && (!leaf.checkHost('localhost') || !leaf.checkIP('127.0.0.1'))) {
          throw new Error('certificate validation failed');
        }
      }

      return {
        directory,
        read,
        groupsFingerprint: new X509Certificate(read('groups.pem')).fingerprint256,
        eventsFingerprint: new X509Certificate(read('events.pem')).fingerprint256,
        locationFingerprint: new X509Certificate(read('location.pem')).fingerprint256,
        notificationsFingerprint: new X509Certificate(read('notifications.pem')).fingerprint256,
      };
    } catch {
      throw new Error('Existing local certificate set is missing, invalid, mismatched, or expired');
    }
  }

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
