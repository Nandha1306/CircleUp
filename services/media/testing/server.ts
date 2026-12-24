import { AlbumStore } from '../src/albums.js';
import { FolderStore } from '../src/folders.js';
import { readFileSync } from 'node:fs';
import { Server, ServerCredentials, loadPackageDefinition } from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { createService } from '../../../packages/server/index.js';
import { createMediaPool } from '../src/database.js';
import { register } from '../src/routes.js';
import { ReservationStore } from '../src/reservations.js';
import { PolicyStore } from '../src/policies.js';
import { UploadStore } from '../src/uploads.js';
import { S3PrivateObjects } from '../src/s3-objects.js';
import { GrpcMembership } from '../src/membership-grpc.js';
import { OutboxDispatcher, ValkeyEvents } from '../src/outbox.js';
import { MediaError } from '../src/errors.js';
import { FilePrivateObjects } from '../src/objects.js';
import type { ServiceDefinition } from '@grpc/grpc-js';

// Deliberately a different image/entrypoint. Fixture authorization cannot be
// enabled with a flag in the production Media image.
if (process.env.NODE_ENV !== 'test' || process.env.MEDIA_INTEGRATION_TEST !== '1')
  throw new Error('Integration-only server');
const user = process.env.MEDIA_TEST_USER!;
const group = process.env.MEDIA_TEST_GROUP!;
const ca = readFileSync('/run/tls/ca.pem');

const definitions = loadPackageDefinition(
  loadSync('contracts/internal.proto', {
    keepCase: true,
    longs: String,
    enums: String,
    defaults: true,
    oneofs: true,
  }),
) as unknown as {
  circleup: { internal: { v1: { MembershipService: { service: ServiceDefinition } } } };
};

const rpc = new Server();

rpc.addService(definitions.circleup.internal.v1.MembershipService.service, {
  checkMembership: (
    call: { request: { user_id: string; group_id: string } },
    callback: (error: null, result: object) => void,
  ) => {
    callback(null, {
      active: call.request.user_id === user && call.request.group_id === group,
      role: 'ROLE_MEMBER',
      revision: '1',
      group_features_available: true,
      region: 'IN',
      organization_id: process.env.MEDIA_TEST_ORGANIZATION,
    });
  },
});

await new Promise<void>((resolve, reject) =>
  rpc.bindAsync(
    '127.0.0.1:9102',
    ServerCredentials.createSsl(
      ca,
      [
        {
          private_key: readFileSync('/run/groups/key.pem'),
          cert_chain: readFileSync('/run/groups/cert.pem'),
        },
      ],
      true,
    ),
    error => (error ? reject(error) : resolve()),
  ),
);

const membershipPeer = new GrpcMembership({
  address: 'localhost:9102',
  caPath: '/run/tls/ca.pem',
  certPath: '/run/tls/cert.pem',
  keyPath: '/run/tls/key.pem',
  protoPath: 'contracts/internal.proto',
});

const pool = createMediaPool();
pool.on('error', () => {});

const objects =
  process.env.MEDIA_TEST_OBJECTS === 's3'
    ? new S3PrivateObjects({
        endpoint: 'https://objects:9000',
        bucket: 'circleup-media-test',
        region: 'us-east-1',
        ca,
      })
    : new FilePrivateObjects('/tmp/media-objects');

const events = new ValkeyEvents('rediss://valkey:6379', {
  ca,
  cert: readFileSync('/run/tls/cert.pem'),
  key: readFileSync('/run/tls/key.pem'),
});

const store = new ReservationStore(pool);
const uploads = new UploadStore(pool, objects);
const outbox = new OutboxDispatcher(pool, events);

const app = createService('media', app =>
  register(app, {
    store,
    uploads,
    albums: new AlbumStore(pool, objects),
    folders: new FolderStore(pool),
    outbox,
    membershipPeer,
    policies: new PolicyStore(pool),
    access: {
      authenticate: async authorization => {
        if (authorization !== `Bearer ${process.env.MEDIA_TEST_TOKEN}`)
          throw new MediaError(401, 'UNAUTHENTICATED', 'Test session required');
        return user;
      },
      membership: membershipPeer.membership.bind(membershipPeer),
      authorizeAdmin: async () => {
        throw new MediaError(403, 'ADMIN_REQUIRED', 'No test administrator');
      },
    },
  }),
);

let active: Promise<unknown> | undefined;

const timer = setInterval(() => {
  if (active) return;

  active = (async () => {
    // The shared local database may contain unrelated work. This isolated
    // integration run must never expire/publish/delete another story's rows.
    await store.expireReservations(group);
    await uploads.cleanupExpired(group);

    const rows = await pool.query(
      "SELECT id FROM media.outbox WHERE event->'data'->>'groupId'=$1",
      [group],
    );

    await outbox.flush(
      50,
      rows.rows.map(row => row.id),
    );
  })()
    .catch(() => {})
    .finally(() => {
      active = undefined;
    });
}, 250);

app.addHook('onClose', async () => {
  clearInterval(timer);
  await active;
  membershipPeer.close();
  rpc.forceShutdown();
  await events.close();
  if (objects instanceof S3PrivateObjects) objects.close();
  await pool.end();
});

for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    void app.close();
  });
await app.listen({ host: '0.0.0.0', port: 8106 });
