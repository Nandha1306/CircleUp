import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, delimiter, resolve } from 'node:path';
import { request, Agent } from 'node:https';
import { CreateBucketCommand, ListBucketsCommand, S3Client } from '@aws-sdk/client-s3';
import { createClient } from 'redis';
import { createMediaPool } from '../services/media/src/database.js';
import { PolicyStore } from '../services/media/src/policies.js';
import { S3PrivateObjects } from '../services/media/src/s3-objects.js';
import { assertPrivateKey } from '../services/media/src/objects.js';
import { verifyS3AdapterTransport } from '../services/media/testing/s3-contract.js';

// This explicit opt-in runner uses real PostgreSQL, TLS S3/Valkey, APISIX and
// mTLS Media/gRPC transports. Identity/Groups business decisions are fixtures.
const root = resolve('.tmp/media-integration');
const useS3 = process.env.MEDIA_TEST_OBJECTS === 's3';
const project = `circleup-media-test-${randomUUID().slice(0, 8)}`;

const compose = [
  'compose',
  '-p',
  project,
  '--env-file',
  resolve('.env.local'),
  '-f',
  'services/media/testing/compose.yaml',
  ...(useS3 ? ['--profile', 's3'] : []),
];

const user = randomUUID();
const group = randomUUID();
const organization = randomUUID();
const access = randomBytes(10).toString('hex');
const secret = randomBytes(20).toString('hex');
const token = randomBytes(32).toString('base64url');

const environment = {
  ...process.env,
  MEDIA_TEST_TLS_ROOT: root.replaceAll('\\', '/'),
  MEDIA_TEST_OBJECTS: useS3 ? 's3' : 'file',
  MEDIA_TEST_S3_ACCESS: access,
  MEDIA_TEST_S3_SECRET: secret,
  MEDIA_TEST_USER: user,
  MEDIA_TEST_GROUP: group,
  MEDIA_TEST_ORGANIZATION: organization,
  MEDIA_TEST_TOKEN: token,
};

const pool = createMediaPool();
pool.on('error', () => {});
let objects: S3PrivateObjects | undefined;
let stream: ReturnType<typeof createClient> | undefined;
let setupStarted = false;
let phase = 'preflight';
const steps: string[] = [];

/** Run a Docker Compose command for the test services. */
function docker(...args: string[]) {
  // Credentials are passed in the environment, never shell text or argv.
  return execFileSync('docker', [...compose, ...args], {
    env: environment,
    stdio: 'inherit',
    timeout: 900_000,
  });
}

/** Create a short-lived certificate for the local TLS checks. */
function certificate(name: string, server: boolean, client: boolean) {
  const folder = resolve(root, name);
  mkdirSync(folder, { recursive: true });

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

  if (name === 'ca') {
    run(
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '2',
      '-keyout',
      resolve(folder, 'key.pem'),
      '-out',
      resolve(folder, 'cert.pem'),
      '-subj',
      '/CN=CircleUp integration-only CA',
      '-addext',
      'basicConstraints=critical,CA:TRUE',
    );

    return;
  }

  writeFileSync(
    resolve(folder, 'extensions.cnf'),
    `subjectAltName=DNS:${name},DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=${[...(server ? ['serverAuth'] : []), ...(client ? ['clientAuth'] : [])].join(',')}\n`,
  );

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
    `/CN=${name}`,
  );

  run(
    'x509',
    '-req',
    '-in',
    resolve(folder, 'request.csr'),
    '-CA',
    resolve(root, 'ca/cert.pem'),
    '-CAkey',
    resolve(root, 'ca/key.pem'),
    '-CAcreateserial',
    '-days',
    '2',
    '-extfile',
    resolve(folder, 'extensions.cnf'),
    '-out',
    resolve(folder, 'cert.pem'),
  );

  writeFileSync(resolve(folder, 'ca.pem'), readFileSync(resolve(root, 'ca/cert.pem')));

  if (name === 'objects') {
    writeFileSync(resolve(folder, 'rustfs_key.pem'), readFileSync(resolve(folder, 'key.pem')));
    writeFileSync(resolve(folder, 'rustfs_cert.pem'), readFileSync(resolve(folder, 'cert.pem')));
  }
}

/** Keep checking until the work succeeds or two minutes pass. */
async function waitFor(work: () => Promise<boolean>, message: string) {
  const end = Date.now() + 120_000;

  while (Date.now() < end) {
    try {
      if (await work()) return;
    } catch {
      /* dependency still starting */
    }

    await new Promise(resolve => setTimeout(resolve, 500));
  }

  throw new Error(message);
}

/** Start the real local services and check the whole upload journey. */
async function main() {
  assert.equal(
    (await pool.query('SELECT current_database() AS name')).rows[0].name,
    'circleup_media',
  );

  mkdirSync(root, { recursive: true });
  for (const [name, server, client] of [
    ['ca', false, false],
    ['media', true, true],
    ['groups', true, false],
    ['objects', true, false],
    ['valkey', true, false],
    ['gateway', false, true],
    ['edge', true, false],
  ] as const)
    certificate(name, server, client);
  const pem = (name: string, file: string) => readFileSync(resolve(root, name, file), 'utf8');
  const ca = readFileSync(resolve(root, 'ca/cert.pem'));
  const agent = new Agent({ ca, rejectUnauthorized: true });

  const tls = {
    ca,
    cert: readFileSync(resolve(root, 'media/cert.pem')),
    key: readFileSync(resolve(root, 'media/key.pem')),
  };

  phase = 'S3 adapter wire contract';
  process.env.AWS_ACCESS_KEY_ID = access;
  process.env.AWS_SECRET_ACCESS_KEY = secret;
  await verifyS3AdapterTransport(root);

  steps.push(
    'S3 adapter wire contract: trusted TLS, conditional immutable writes, identical/changed retries, bounded reads, path validation and idempotent deletion (fixture; real provider acceptance separate)',
  );

  const routes = [
    {
      id: 'album-photo',
      uri: '/v1/groups/:groupId/photos/:photoId',
      methods: ['GET'],
      upstream_id: 'media',
    },
    {
      id: 'album-content',
      uri: '/v1/groups/:groupId/photos/:photoId/content',
      methods: ['GET'],
      upstream_id: 'media',
    },
    {
      id: 'reserve',
      uri: '/v1/groups/:groupId/photos',
      methods: ['POST', 'GET'],
      upstream_id: 'media',
    },
    {
      id: 'upload',
      uri: '/v1/groups/:groupId/photos/:photoId/upload',
      methods: ['PUT'],
      upstream_id: 'media',
    },
    {
      id: 'complete',
      uri: '/v1/groups/:groupId/photos/:photoId/complete',
      methods: ['POST'],
      upstream_id: 'media',
    },
  ];

  writeFileSync(
    resolve(root, 'apisix.yaml'),
    JSON.stringify({
      routes,
      upstreams: [
        {
          id: 'media',
          type: 'roundrobin',
          scheme: 'https',
          pass_host: 'node',
          nodes: { 'media:8106': 1 },
          retries: 0,
          timeout: { connect: 3, send: 15, read: 30 },
          tls: { client_cert: pem('gateway', 'cert.pem'), client_key: pem('gateway', 'key.pem') },
        },
      ],
      global_rules: [
        {
          id: 'headers',
          plugins: {
            'request-id': { include_in_response: true },
            'proxy-rewrite': {
              headers: { remove: ['X-User-Id', 'X-User-Roles', 'X-Organization-Id'] },
            },
          },
        },
      ],
      ssls: [
        {
          id: 'edge',
          snis: ['localhost'],
          cert: pem('edge', 'cert.pem'),
          key: pem('edge', 'key.pem'),
        },
      ],
    }) + '\n#END\n',
  );

  await new PolicyStore(pool).update(
    user,
    randomUUID(),
    {
      scope: { type: 'organization', id: organization },
      expectedVersion: 'v0',
      values: { enabled: true, imageMaxBytes: 10_000_000, groupStorageMaxBytes: 20_000_000 },
      reason: 'Isolated gateway integration',
    },
    'media-integration',
  );

  phase = 'container build/start';
  setupStarted = true;
  docker('up', '-d', '--build');
  phase = 'provider readiness';

  // SDK credentials are explicit here because these are generated per-run test
  // credentials, unrelated to any deployment or existing workstation account.
  if (useS3) {
    const s3 = new S3Client({
      endpoint: 'https://localhost:19000',
      region: 'us-east-1',
      forcePathStyle: true,
      credentials: { accessKeyId: access, secretAccessKey: secret },
      maxAttempts: 1,
      requestHandler: { httpsAgent: agent, connectionTimeout: 1000, requestTimeout: 2000 },
    });

    await waitFor(async () => {
      await s3.send(new ListBucketsCommand({}));
      return true;
    }, 'Object storage did not start');

    await s3.send(new CreateBucketCommand({ Bucket: 'circleup-media-test' }));
    s3.destroy();
    // Only this process and its child containers receive the generated credentials.
    process.env.AWS_ACCESS_KEY_ID = access;
    process.env.AWS_SECRET_ACCESS_KEY = secret;

    objects = new S3PrivateObjects({
      endpoint: 'https://localhost:19000',
      bucket: 'circleup-media-test',
      region: 'us-east-1',
      ca,
    });

    await objects.ready();
  }

  /** Read a stored original directly, to compare it with the upload. */
  const readOriginal = async (key: string) => {
    assertPrivateKey(key);
    if (objects) return objects.read(key);

    const result = execFileSync(
      'docker',
      [
        ...compose,
        'exec',
        '-T',
        'media',
        'node',
        '-e',
        `const fs=require('node:fs'); const path='/tmp/media-objects/'+process.argv[1]; process.stdout.write(fs.existsSync(path)?fs.readFileSync(path).toString('base64'):'missing');`,
        key,
      ],
      { env: environment, encoding: 'utf8', timeout: 5000 },
    );

    return result === 'missing' ? undefined : Buffer.from(result, 'base64');
  };

  stream = createClient({
    url: 'rediss://localhost:16379',
    socket: {
      tls: true,
      ...tls,
      rejectUnauthorized: true,
      reconnectStrategy: false,
      connectTimeout: 2000,
    },
  });

  stream.on('error', () => {});
  await stream.connect();

  /** Send one request through the gateway. */
  const call = (
    path: string,
    method = 'GET',
    body?: Buffer,
    headers: Record<string, string> = {},
  ) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = request(
        {
          hostname: 'localhost',
          port: 18446,
          path,
          method,
          agent,
          headers: {
            authorization: `Bearer ${token}`,
            ...(body ? { 'content-length': String(body.length) } : {}),
            ...headers,
          },
        },
        response => {
          let data = '';

          response.on('data', chunk => {
            data += chunk;
          });

          response.on('end', () => resolve({ status: response.statusCode!, body: data }));
        },
      );

      req.on('error', reject);
      req.setTimeout(10_000, () => req.destroy(new Error('Gateway timed out')));
      req.end(body);
    });

  await waitFor(async () => (await call('/not-a-route')).status === 404, 'APISIX did not start');
  phase = 'gateway upload/completion';
  const photoPath = `/v1/groups/${group}/photos`;
  const bytes = Buffer.from('ffd8ff010203', 'hex');
  const input = Buffer.from(JSON.stringify({ contentType: 'image/jpeg', bytes: bytes.length }));

  await waitFor(
    async () =>
      (
        await call(photoPath, 'POST', input, {
          'content-type': 'application/json',
          authorization: 'Bearer invalid',
          'idempotency-key': randomUUID(),
        })
      ).status === 401,
    'Media/mTLS did not start',
  );

  /** Reserve a new photo upload. */
  const reserve = async () => {
    const response = await call(photoPath, 'POST', input, {
      'content-type': 'application/json',
      'idempotency-key': randomUUID(),
    });

    assert.equal(response.status, 201);
    return JSON.parse(response.body) as { photoId: string; uploadUrl: string; uploadToken: string };
  };

  const grant = await reserve();
  const uploadHeaders = { 'content-type': 'image/jpeg', 'upload-token': grant.uploadToken };

  assert.equal(
    (
      await call(grant.uploadUrl, 'PUT', bytes, {
        ...uploadHeaders,
        'upload-token': 'invalid-token-0001',
      })
    ).status,
    403,
  );

  assert.equal((await call(grant.uploadUrl, 'PUT', bytes, uploadHeaders)).status, 204);
  assert.equal((await call(grant.uploadUrl, 'PUT', bytes, uploadHeaders)).status, 204);

  assert.equal(
    (await call(grant.uploadUrl, 'PUT', Buffer.from('ffd8ff999999', 'hex'), uploadHeaders)).status,
    409,
  );

  const key = randomUUID();

  const completions = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      call(`${photoPath}/${grant.photoId}/complete`, 'POST', undefined, {
        'idempotency-key': i < 4 ? key : randomUUID(),
      }),
    ),
  );

  assert.ok(completions.every(response => response.status === 202));

  /** List the events published for one photo. */
  const photoEvents = async (id: string) =>
    ((await stream!.xRange('media.events', '-', '+')) ?? [])
      .flatMap(row => (row?.message?.event ? [JSON.parse(row.message.event)] : []))
      .filter(event => event.data.photoId === id);

  await waitFor(
    async () => (await photoEvents(grant.photoId)).length === 1,
    'Outbox event not delivered',
  );

  assert.equal((await photoEvents(grant.photoId)).length, 1);

  const total = (
    await pool.query('SELECT used_bytes,reserved_bytes FROM media.albums WHERE group_id=$1', [
      group,
    ])
  ).rows[0];

  assert.deepEqual(total, { used_bytes: '6', reserved_bytes: '0' });
  const objectKey = `private/groups/${group}/photos/${grant.photoId}/original`;
  assert.deepEqual(await readOriginal(objectKey), bytes);

  if (objects) {
    await objects.put(objectKey, bytes);

    await assert.rejects(
      objects.put(objectKey, Buffer.from('ffd8ff999999', 'hex')),
      (error: unknown) =>
        !!error && typeof error === 'object' && 'code' in error && error.code === 'UPLOAD_MISMATCH',
    );

    const untrusted = new S3PrivateObjects({
      endpoint: 'https://localhost:19000',
      bucket: 'circleup-media-test',
      region: 'us-east-1',
    });

    try {
      await assert.rejects(untrusted.ready());
    } finally {
      untrusted.close();
    }

    // A real object exists here; anonymous access must be denied, not mistaken
    // for a missing-object 404 that could hide a public bucket configuration.
    const anonymous = await new Promise<number>((resolve, reject) => {
      const req = request(
        { hostname: 'localhost', port: 19000, path: `/circleup-media-test/${objectKey}`, agent },
        res => {
          res.resume();
          res.on('end', () => resolve(res.statusCode!));
        },
      );

      req.on('error', reject);
      req.end();
    });

    assert.equal(anonymous, 403);
  } else {
    assert.equal((await call('/' + objectKey)).status, 404);
  }

  execFileSync(
    'docker',
    [
      ...compose,
      'exec',
      '-T',
      'media',
      'node',
      '--input-type=module',
      '-e',
      `
    import https from 'node:https'; import {readFileSync} from 'node:fs';
    await new Promise((resolve,reject) => {
      const req=https.get('https://127.0.0.1:8106/healthz',{ca:readFileSync('/run/tls/ca.pem'),servername:'media'},res=>{res.resume();reject(new Error('Missing client certificate was accepted'));});
      req.on('error',resolve); req.setTimeout(2000,()=>{req.destroy();reject(new Error('Private TLS probe timed out'));});
    });
  `,
    ],
    { env: environment, stdio: 'pipe', timeout: 5000 },
  );

  steps.push(
    `APISIX HTTPS to mTLS Media; mTLS membership RPC; immutable private ${useS3 ? 'S3' : 'filesystem'} upload; eight completion retries create one stream event and one quota transfer; original not publicly served`,
  );

  phase = 'expiry and deletion';
  const abandoned = await reserve();

  assert.equal(
    (
      await call(abandoned.uploadUrl, 'PUT', bytes, {
        'content-type': 'image/jpeg',
        'upload-token': abandoned.uploadToken,
      })
    ).status,
    204,
  );

  await pool.query(
    "UPDATE media.photo_reservations SET expires_at=now()-interval '1 second' WHERE id=$1",
    [abandoned.photoId],
  );

  await waitFor(async () => {
    const row = (
      await pool.query(
        'SELECT status,storage_cleanup_pending FROM media.photo_reservations WHERE id=$1',
        [abandoned.photoId],
      )
    ).rows[0];

    return row.status === 'expired' && !row.storage_cleanup_pending;
  }, 'Expired object was not reclaimed');

  assert.equal(
    await readOriginal(`private/groups/${group}/photos/${abandoned.photoId}/original`),
    undefined,
  );

  assert.deepEqual(
    (
      await pool.query('SELECT used_bytes,reserved_bytes FROM media.albums WHERE group_id=$1', [
        group,
      ])
    ).rows[0],
    { used_bytes: '6', reserved_bytes: '0' },
  );

  steps.push(
    'Expired uploaded original deleted; reserved quota restored without altering submitted usage',
  );

  phase = 'Valkey outage and recovery';
  docker('stop', 'valkey');
  const queued = await reserve();

  assert.equal(
    (
      await call(queued.uploadUrl, 'PUT', bytes, {
        'content-type': 'image/jpeg',
        'upload-token': queued.uploadToken,
      })
    ).status,
    204,
  );

  assert.equal(
    (
      await call(`${photoPath}/${queued.photoId}/complete`, 'POST', undefined, {
        'idempotency-key': randomUUID(),
      })
    ).status,
    202,
  );

  const pending = await pool.query(
    "SELECT published_at FROM media.outbox WHERE event->'data'->>'photoId'=$1",
    [queued.photoId],
  );

  assert.equal(pending.rows[0].published_at, null);
  docker('start', 'valkey');
  if (stream.isOpen) stream.destroy();

  await waitFor(async () => {
    if (!stream!.isOpen) await stream!.connect();
    return (await stream!.ping()) === 'PONG';
  }, 'Valkey did not recover');

  await waitFor(
    async () => (await photoEvents(queued.photoId)).length === 1,
    'Pending outbox did not recover',
  );

  steps.push('Valkey outage keeps accepted work in PostgreSQL; delivery resumes after restart');

  phase = '10 MB gateway plumbing and size limits';
  // Synthetic container-signature bytes exercise transport/storage accounting,
  // not image decoding or real-photo performance (which belong to MO-A04/07).
  const large = Buffer.alloc(10_000_000);
  bytes.copy(large);
  large[large.length - 2] = 0xff;
  large[large.length - 1] = 0xd9;

  const largeInput = Buffer.from(
    JSON.stringify({ bytes: large.length, contentType: 'image/jpeg' }),
  );

  const largeReservation = await call(photoPath, 'POST', largeInput, {
    'content-type': 'application/json',
    'idempotency-key': randomUUID(),
  });

  assert.equal(largeReservation.status, 201);
  const largeGrant = JSON.parse(largeReservation.body);

  assert.equal(
    (
      await call(largeGrant.uploadUrl, 'PUT', large, {
        'content-type': 'image/jpeg',
        'upload-token': largeGrant.uploadToken,
      })
    ).status,
    204,
  );

  assert.equal(
    (
      await call(`${photoPath}/${largeGrant.photoId}/complete`, 'POST', undefined, {
        'idempotency-key': randomUUID(),
      })
    ).status,
    202,
  );

  await waitFor(
    async () => (await photoEvents(largeGrant.photoId)).length === 1,
    'Large upload submission not delivered',
  );

  const oversized = Buffer.from(
    JSON.stringify({ bytes: large.length + 1, contentType: 'image/jpeg' }),
  );

  assert.equal(
    (
      await call(photoPath, 'POST', oversized, {
        'content-type': 'application/json',
        'idempotency-key': randomUUID(),
      })
    ).status,
    413,
  );

  assert.equal(
    (
      await call(largeGrant.uploadUrl, 'PUT', bytes, {
        'content-type': 'image/jpeg',
        'content-length': String(12 * 1024 * 1024 + 1),
        'upload-token': largeGrant.uploadToken,
      })
    ).status,
    413,
  );

  assert.deepEqual(
    (
      await pool.query('SELECT used_bytes,reserved_bytes FROM media.albums WHERE group_id=$1', [
        group,
      ])
    ).rows[0],
    { used_bytes: '10000012', reserved_bytes: '0' },
  );

  steps.push(
    '10 MB synthetic upload/completion traverses the gateway; policy oversize and edge body limit return 413 without extra quota',
  );

  const album = await call(photoPath);
  assert.equal(album.status, 200);

  assert.ok(
    JSON.parse(album.body).items.some((photo: { id: string }) => photo.id === grant.photoId),
  );

  assert.equal((await call(`${photoPath}/${grant.photoId}`)).status, 200);
  assert.equal((await call(`${photoPath}/${grant.photoId}/content?variant=download`)).status, 404);
  assert.equal((await call(`${photoPath}/${grant.photoId}/content?variant=original`)).status, 400);

  assert.equal(
    (await call(photoPath, 'GET', undefined, { authorization: 'Bearer invalid' })).status,
    401,
  );

  steps.push(
    'A05 album/metadata GET routing works through HTTPS/mTLS; unsigned reads and unapproved/original content are denied',
  );

  writeFileSync(
    resolve(root, 'result.json'),
    JSON.stringify(
      {
        checkedAt: new Date().toISOString(),
        storage: useS3 ? 's3' : 'private-filesystem',
        steps,
        limitations: [
          'Synthetic Identity/Groups business decisions',
          'No worker/image decoding acceptance',
          'No deployed DevOps handoff',
          'At-least-once event delivery requires consumer deduplication',
        ],
      },
      null,
      2,
    ),
  );

  console.log('PASS:', steps.join('\nPASS: '));
}

/** Run the checks and report failures without printing secrets. */
async function run() {
  try {
    await main();
  } catch (error) {
    console.error(
      `Media integration failed during ${phase}; credentials/provider payloads omitted.`,
    );

    if (error instanceof Error) console.error('Error type:', error.name);

    if (phase === 'S3 adapter wire contract' && error instanceof Error) {
      let message = error.message;
      for (const value of [access, secret, token, process.env.PGPASSWORD].filter(
        (value): value is string => !!value,
      ))
        message = message.replaceAll(value, '[redacted]');
      console.error(message);
    }

    if ((phase === 'preflight' || error instanceof assert.AssertionError) && error instanceof Error)
      console.error(error.message.slice(0, 500));

    if (setupStarted) {
      try {
        let log = execFileSync('docker', [...compose, 'logs', '--tail', '80'], {
          env: environment,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 10_000,
        });

        for (const value of [access, secret, token, process.env.PGPASSWORD].filter(
          (value): value is string => !!value,
        ))
          log = log.replaceAll(value, '[redacted]');
        writeFileSync(resolve(root, 'services.log'), log);

        console.error(
          'Sanitized local service diagnostics saved in .tmp/media-integration/services.log',
        );
      } catch {
        /* cleanup still runs when containers never started */
      }
    }

    process.exitCode = 1;
  } finally {
    // Stop only this runner's project. Never stop an existing gateway or delete a
    // shared database/volume. Row cleanup is restricted to the random test actor.
    if (setupStarted) {
      try {
        docker('down', '--volumes', '--remove-orphans');
      } catch {
        process.exitCode = 1;
      }
    }

    if (stream?.isOpen) stream.destroy();
    objects?.close();

    try {
      await pool.query('DELETE FROM media.completion_receipts WHERE actor_id=$1', [user]);

      await pool.query(
        "DELETE FROM media.outbox WHERE event->'data'->>'groupId'=$1 OR event->'data'->>'policyId' IN (SELECT id::text FROM media.policies WHERE scope_id=$2)",
        [group, organization],
      );

      await pool.query('DELETE FROM media.photo_reservations WHERE group_id=$1', [group]);
      await pool.query('DELETE FROM media.albums WHERE group_id=$1', [group]);
      await pool.query('DELETE FROM media.policy_receipts WHERE actor_id=$1', [user]);

      await pool.query(
        'DELETE FROM media.policy_audit WHERE policy_id IN (SELECT id FROM media.policies WHERE scope_id=$1)',
        [organization],
      );

      await pool.query('DELETE FROM media.policies WHERE scope_id=$1', [organization]);
    } finally {
      await pool.end();
    }
  }
}

void run().catch(() => {
  console.error('Media integration cleanup failed; inspect only this test project.');
  process.exitCode = 1;
});
