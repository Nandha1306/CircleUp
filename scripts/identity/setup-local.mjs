// Generate local-only signing/TLS material without opening or rewriting environment files.
import { generateKeyPairSync, X509Certificate } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';

if (process.env.NODE_ENV === 'production') throw new Error('Local setup is forbidden in production');

const directory = resolve('.tmp/identity-local');
if (existsSync(directory)) {
  throw new Error('Local key directory already exists. Reuse it; do not rotate keys accidentally.');
}

mkdirSync(directory, { recursive: true });
const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
writeFileSync(join(directory, 'signing-private.pem'), pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
writeFileSync(join(directory, 'signing-public.pem'), pair.publicKey.export({ type: 'spki', format: 'pem' }));

const openssl = process.env.OPENSSL_BIN ?? (process.platform === 'win32'
  ? 'C:/Program Files/Git/usr/bin/openssl.exe' : 'openssl');

/** Pass arguments directly, keeping keys and certificate generation out of shell interpolation. */
function run(...args) {
  execFileSync(openssl, args, {
    cwd: directory,
    stdio: 'pipe',
    env: { ...process.env, PATH: dirname(openssl) + delimiter + process.env.PATH },
  });
}

run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30',
  '-keyout', 'ca-key.pem', '-out', 'ca.pem', '-subj', '/CN=CircleUp local Identity CA',
  '-addext', 'basicConstraints=critical,CA:TRUE');

for (const name of ['tls', 'groups']) {
  const destination = join(directory, name);
  mkdirSync(destination);
  writeFileSync(join(destination, 'ca.pem'), readFileSync(join(directory, 'ca.pem')));
  writeFileSync(join(destination, 'extensions.txt'), name === 'tls'
    ? 'subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n'
    : 'extendedKeyUsage=clientAuth\n');
  run('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(name, 'key.pem'),
    '-out', join(name, 'request.csr'), '-subj', `/CN=circleup-${name}`);
  run('x509', '-req', '-in', join(name, 'request.csr'), '-CA', 'ca.pem', '-CAkey', 'ca-key.pem',
    '-CAcreateserial', '-out', join(name, 'cert.pem'), '-days', '30', '-extfile', join(name, 'extensions.txt'));
}

const fingerprint = new X509Certificate(readFileSync(join(directory, 'groups/cert.pem'))).fingerprint256;
console.log('Local material created under ignored .tmp/identity-local. Add the configuration-example settings to your existing local environment file.');
console.log(`IDENTITY_GROUPS_CERT_FINGERPRINT=${fingerprint}`);
console.log('Groups client TLS directory: .tmp/identity-local/groups; target: localhost:9101.');
