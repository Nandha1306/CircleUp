import { spawnSync, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve, dirname, delimiter } from 'node:path';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';

// Generate isolated two-day test certificates, never reuse deployed keys.
// Own container and loopback port; no existing queue or database is reset.
async function main() {
  const name = 'circleup-a04-' + randomUUID().slice(0, 8);
  const root = resolve('.tmp/media-worker-tests');
  mkdirSync(root, { recursive: true });

  const openssl =
    process.env.OPENSSL_BIN ??
    (process.platform === 'win32'
      ? resolve(
          dirname(
            execFileSync('where.exe', ['git'], { encoding: 'utf8' }).trim().split(/\r?\n/)[0],
          ),
          '../usr/bin/openssl.exe',
        )
      : 'openssl');

  /** Run OpenSSL without printing private output. */
  const run = (...args: string[]) =>
    execFileSync(openssl, args, {
      stdio: 'pipe',
      env: { ...process.env, PATH: dirname(openssl) + delimiter + process.env.PATH },
    });

  run(
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '2',
    '-keyout',
    resolve(root, 'ca-key.pem'),
    '-out',
    resolve(root, 'ca.pem'),
    '-subj',
    '/CN=CircleUp worker test CA',
    '-addext',
    'basicConstraints=critical,CA:TRUE',
  );

  for (const service of ['valkey', 'media']) {
    const folder = resolve(root, service);
    mkdirSync(folder, { recursive: true });

    run(
      'req',
      '-new',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      resolve(folder, 'key.pem'),
      '-out',
      resolve(folder, 'request.csr'),
      '-subj',
      `/CN=${service}`,
    );

    writeFileSync(
      resolve(folder, 'extensions.cnf'),
      `subjectAltName=DNS:localhost,DNS:host.docker.internal\nextendedKeyUsage=${service === 'media' ? 'clientAuth' : 'serverAuth'}\n`,
    );

    run(
      'x509',
      '-req',
      '-in',
      resolve(folder, 'request.csr'),
      '-CA',
      resolve(root, 'ca.pem'),
      '-CAkey',
      resolve(root, 'ca-key.pem'),
      '-CAcreateserial',
      '-days',
      '2',
      '-extfile',
      resolve(folder, 'extensions.cnf'),
      '-out',
      resolve(folder, 'cert.pem'),
    );

    writeFileSync(resolve(folder, 'ca.pem'), readFileSync(resolve(root, 'ca.pem')));
  }

  let started = false;

  try {
    execFileSync(
      'docker',
      [
        'run',
        '-d',
        '--name',
        name,
        '-p',
        '127.0.0.1:16479:6379',
        '--mount',
        `type=bind,source=${resolve(root, 'valkey')},target=/run/tls,readonly`,
        'valkey/valkey:8.1.3',
        'valkey-server',
        '--port',
        '0',
        '--tls-port',
        '6379',
        '--tls-cert-file',
        '/run/tls/cert.pem',
        '--tls-key-file',
        '/run/tls/key.pem',
        '--tls-ca-cert-file',
        '/run/tls/ca.pem',
        '--tls-auth-clients',
        'yes',
      ],
      { stdio: 'inherit' },
    );

    started = true;
    await new Promise(resolve => setTimeout(resolve, 1500));

    const result = spawnSync(
      process.execPath,
      ['node_modules/vitest/vitest.mjs', 'run', 'tests/media-worker-db.test.ts'],
      {
        stdio: 'inherit',
        env: {
          ...process.env,
          MEDIA_DB_TEST: '1',
          MEDIA_WORKER_TEST_IMAGE: process.argv.includes('--image')
            ? 'circleup-media:mo-a04'
            : undefined,
          MEDIA_WORKER_TEST_VALKEY: 'rediss://localhost:16479',
          MEDIA_WORKER_TEST_TLS: root,
        },
      },
    );

    process.exitCode = result.status ?? 1;
  } finally {
    if (started) execFileSync('docker', ['rm', '-f', name], { stdio: 'inherit' });
  }
}

void main().catch(() => {
  console.error(
    'Worker acceptance setup failed; check Docker, OpenSSL and dedicated DB configuration',
  );

  process.exitCode = 1;
});
