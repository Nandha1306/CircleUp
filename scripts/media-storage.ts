import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, delimiter, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { Agent, request } from 'node:https';
import { CreateBucketCommand, HeadBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { S3PrivateObjects } from '../services/media/src/s3-objects.js';

// Persistent developer storage has its own port/volume, separate from disposable
// integration runs. Re-running setup preserves both credentials and objects.
const root = resolve('.tmp/media-storage');
const envFile = resolve(root, 'media.env');
const bucket = 'circleup-media-local';
const endpoint = 'https://localhost:19001';

/** Start or stop the local private photo storage. */
async function main() {
  const action = process.argv[2] ?? 'up';
  if (!['up', 'down'].includes(action)) throw new Error('Choose up or down');
  mkdirSync(root, { recursive: true });

  if (!existsSync(envFile)) {
    if (action === 'down') return;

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

    // A local CA signs a localhost certificate; TLS verification stays enabled.
    run(
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '90',
      '-keyout',
      resolve(root, 'ca-key.pem'),
      '-out',
      resolve(root, 'ca.pem'),
      '-subj',
      '/CN=CircleUp local storage CA',
      '-addext',
      'basicConstraints=critical,CA:TRUE',
    );

    run(
      'req',
      '-new',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      resolve(root, 'rustfs_key.pem'),
      '-out',
      resolve(root, 'request.csr'),
      '-subj',
      '/CN=localhost',
    );

    writeFileSync(
      resolve(root, 'extensions.cnf'),
      'subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n',
    );

    run(
      'x509',
      '-req',
      '-in',
      resolve(root, 'request.csr'),
      '-CA',
      resolve(root, 'ca.pem'),
      '-CAkey',
      resolve(root, 'ca-key.pem'),
      '-CAcreateserial',
      '-days',
      '90',
      '-extfile',
      resolve(root, 'extensions.cnf'),
      '-out',
      resolve(root, 'rustfs_cert.pem'),
    );

    const path = root.replaceAll('\\', '/');

    writeFileSync(
      envFile,
      `MEDIA_S3_ENDPOINT=${endpoint}\nMEDIA_S3_BUCKET=${bucket}\nAWS_REGION=us-east-1\nAWS_ACCESS_KEY_ID=${randomBytes(16).toString('hex')}\nAWS_SECRET_ACCESS_KEY=${randomBytes(32).toString('hex')}\nMEDIA_S3_CA_FILE=${path}/ca.pem\nMEDIA_STORAGE_TLS_ROOT=${path}\n`,
      { mode: 0o600 },
    );
  }

  const config = parseEnv(readFileSync(envFile, 'utf8'));

  /** Read a setting that must exist. */
  const required = (name: string) => {
    const value = config[name];
    if (!value) throw new Error('Incomplete local storage configuration');
    return value;
  };

  const compose = ['compose', '--env-file', envFile, '-f', 'services/media/storage/compose.yaml'];

  execFileSync('docker', [...compose, ...(action === 'up' ? ['up', '-d'] : ['down'])], {
    stdio: 'inherit',
    env: { ...process.env, ...config },
    timeout: 900_000,
  });

  if (action === 'down') {
    console.log('Local storage stopped; volume and configuration retained.');
    return;
  }

  const ca = readFileSync(required('MEDIA_S3_CA_FILE'));
  const agent = new Agent({ ca, rejectUnauthorized: true });

  const client = new S3Client({
    endpoint,
    region: required('AWS_REGION'),
    forcePathStyle: true,
    credentials: {
      accessKeyId: required('AWS_ACCESS_KEY_ID'),
      secretAccessKey: required('AWS_SECRET_ACCESS_KEY'),
    },
    requestHandler: { httpsAgent: agent, connectionTimeout: 1000, requestTimeout: 2000 },
    maxAttempts: 1,
  });

  Object.assign(process.env, config);
  const objects = new S3PrivateObjects({ endpoint, bucket, region: required('AWS_REGION'), ca });

  try {
    const deadline = Date.now() + 120_000;

    while (true) {
      try {
        await client.send(new HeadBucketCommand({ Bucket: bucket }));
        break;
      } catch (error) {
        if (
          (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404
        ) {
          await client.send(new CreateBucketCommand({ Bucket: bucket }));
          break;
        }

        if (Date.now() > deadline) throw new Error('Storage not ready');
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }

    // Probe a unique object only. Never enumerate or remove another upload.
    const key = `private/groups/${randomUUID()}/photos/${randomUUID()}/original`;
    const bytes = Buffer.from('ffd8ff010203', 'hex');

    try {
      await objects.put(key, bytes);
      await objects.put(key, bytes);
      if (!(await objects.read(key))?.equals(bytes)) throw new Error('Read mismatch');
      let rejected = false;

      try {
        await objects.put(key, Buffer.from('ffd8ff999999', 'hex'));
      } catch (error) {
        rejected = (error as { code?: string }).code === 'UPLOAD_MISMATCH';
      }

      if (!rejected) throw new Error('Changed retry accepted');

      const status = await new Promise<number>((resolve, reject) => {
        const req = request(`${endpoint}/${bucket}/${key}`, { agent }, res => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });

        req.on('error', reject);
        req.setTimeout(5000, () => req.destroy(new Error('Anonymous check timeout')));
        req.end();
      });

      if (status !== 403) throw new Error('Anonymous original access was not denied');
    } finally {
      await objects.remove(key);
    }

    writeFileSync(
      resolve(root, 'result.json'),
      JSON.stringify(
        {
          checkedAt: new Date().toISOString(),
          provider: 'RustFS',
          endpoint,
          checks: [
            'trusted TLS',
            'private bucket',
            'immutable create',
            'identical retry',
            'changed retry denied',
            'read',
            'anonymous GET denied',
            'delete',
          ],
        },
        null,
        2,
      ),
    );

    console.log(
      'PASS: persistent local S3-compatible storage. Configuration: .tmp/media-storage/media.env (private; do not commit).',
    );
  } finally {
    objects.close();
    client.destroy();
    agent.destroy();
  }
}

void main().catch(() => {
  console.error(
    'Local storage setup failed. Check Docker, port 19001, image access and certificate validity. Credentials omitted.',
  );

  process.exitCode = 1;
});
