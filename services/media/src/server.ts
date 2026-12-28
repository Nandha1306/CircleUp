import { memberMode } from '../../../packages/member-auth/requests.js';
import { memberAccess } from './member-access.js';
import { DeletionStore } from './deletions.js';
import { AlbumStore } from './albums.js';
import { FolderStore } from './folders.js';
import { createService } from '../../../packages/server/index.js';
import { register } from './routes.js';
import { createMediaPool } from './database.js';
import { assertLocalDemo, demoAccess } from './demo.js';
import { ReservationStore } from './reservations.js';
import { PolicyStore } from './policies.js';
import { FilePrivateObjects } from './objects.js';
import { UploadStore } from './uploads.js';
import { S3PrivateObjects } from './s3-objects.js';
import { OutboxDispatcher, ValkeyEvents } from './outbox.js';
import { GrpcMembership } from './membership-grpc.js';
import { GrpcPhotoPreviews } from './photo-preview-grpc.js';
import { readFileSync } from 'node:fs';

const demo = process.env.MEDIA_DEMO_MODE === '1';
const connected = memberMode();
if (demo && connected) throw new Error('Choose connected members or media demo mode');
if (demo) assertLocalDemo();

if (
  connected &&
  process.env.CIRCLEUP_LOCAL !== '1' &&
  (!process.env.MEDIA_S3_ENDPOINT || !process.env.MEDIA_VALKEY_URL)
) {
  throw new Error('Connected deployment requires private object storage and event delivery');
}

const pool = demo || connected ? createMediaPool() : undefined;
const store = pool ? new ReservationStore(pool) : undefined;

// Connected mode uses verified Identity sessions and the private Groups peer.
const optionalFile = (name: string) =>
  process.env[name] ? readFileSync(process.env[name]!) : undefined;

const objects = pool
  ? process.env.MEDIA_S3_ENDPOINT
    ? new S3PrivateObjects({
        endpoint: process.env.MEDIA_S3_ENDPOINT,
        bucket: process.env.MEDIA_S3_BUCKET ?? '',
        region: process.env.AWS_REGION ?? 'us-east-1',
        ca: optionalFile('MEDIA_S3_CA_FILE'),
      })
    : new FilePrivateObjects(process.env.MEDIA_OBJECT_ROOT ?? '.tmp/media-objects')
  : undefined;

const uploads = pool && objects ? new UploadStore(pool, objects) : undefined;

const events =
  pool && process.env.MEDIA_VALKEY_URL
    ? new ValkeyEvents(
        process.env.MEDIA_VALKEY_URL,
        process.env.MEDIA_VALKEY_CA_FILE
          ? {
              ca: readFileSync(process.env.MEDIA_VALKEY_CA_FILE),
              cert: optionalFile('MEDIA_VALKEY_CERT_FILE'),
              key: optionalFile('MEDIA_VALKEY_KEY_FILE'),
            }
          : undefined,
      )
    : undefined;

const outbox = pool && events ? new OutboxDispatcher(pool, events) : undefined;

const membershipPeer =
  pool && process.env.MEDIA_GROUPS_GRPC_ADDRESS
    ? new GrpcMembership({
        address: process.env.MEDIA_GROUPS_GRPC_ADDRESS,
        caPath: process.env.MEDIA_GROUPS_CA_FILE ?? '',
        certPath: process.env.MEDIA_GROUPS_CERT_FILE ?? '',
        keyPath: process.env.MEDIA_GROUPS_KEY_FILE ?? '',
        protoPath: process.env.MEDIA_INTERNAL_PROTO,
      })
    : undefined;

// Optional: without the Admin address, photo previews answer 503 and everything else works.
const previews =
  pool && process.env.MEDIA_ADMIN_GRPC_ADDRESS
    ? new GrpcPhotoPreviews({
        address: process.env.MEDIA_ADMIN_GRPC_ADDRESS,
        caPath: process.env.MEDIA_ADMIN_CA_FILE ?? '',
        certPath: process.env.MEDIA_ADMIN_CERT_FILE ?? '',
        keyPath: process.env.MEDIA_ADMIN_KEY_FILE ?? '',
        protoPath: process.env.MEDIA_INTERNAL_PROTO,
      })
    : undefined;

if (connected && !membershipPeer)
  throw new Error('Connected Media requires the Groups membership peer');

const access = connected
  ? memberAccess(membershipPeer!)
  : {
      ...demoAccess,
      ...(membershipPeer ? { membership: membershipPeer.membership.bind(membershipPeer) } : {}),
    };

const app = createService('media', app =>
  register(
    app,
    store && pool && uploads
      ? {
          store,
          uploads,
          pool,
          deletions: new DeletionStore(pool),
          albums: new AlbumStore(pool, objects!),
          folders: new FolderStore(pool),
          previews,
          outbox,
          membershipPeer,
          policies: new PolicyStore(pool),
          access,
        }
      : undefined,
  ),
);

if (store && pool && uploads) {
  pool.on('error', () => app.log.error('Media database connection failed'));

  try {
    await store.ready();
    await uploads.ready();
    await new DeletionStore(pool).ready();
    await outbox?.ready();
    await membershipPeer?.ready();
  } catch {
    await pool.end();
    throw new Error(
      'Media dependencies unavailable or migrations/configuration missing. Check the database, private storage, configured peers and Valkey.',
    );
  }

  // Swagger publishes the demo tokens, so it exists only in local demo mode.
  if (demo) {
    const { registerSwagger } = await import('./swagger.js');
    registerSwagger(app);
  }

  let cleanup: Promise<void> | undefined;

  const timer = setInterval(() => {
    if (cleanup) return;

    cleanup = store
      .expireReservations()
      .then(() => uploads.cleanupExpired())
      .catch(() => {
        app.log.error('Reservation expiry failed; will retry');
      })
      .finally(() => {
        cleanup = undefined;
      });
  }, 30_000);

  timer.unref();
  let delivery: Promise<unknown> | undefined;

  const deliveryTimer = outbox
    ? setInterval(() => {
        if (delivery) return;

        delivery = outbox
          .flush()
          .catch(() => app.log.error('Media outbox delivery failed; pending rows retained'))
          .finally(() => {
            delivery = undefined;
          });
      }, 1000)
    : undefined;

  deliveryTimer?.unref();

  app.addHook('onClose', async () => {
    clearInterval(timer);
    if (deliveryTimer) clearInterval(deliveryTimer);
    await cleanup;
    await delivery;
    await events?.close();
    membershipPeer?.close();
    previews?.close();
    if (objects instanceof S3PrivateObjects) objects.close();
    await pool.end();
  });
}

await app.listen({
  port: 8106,
  host: process.env.CIRCLEUP_LOCAL === '1' ? '127.0.0.1' : '0.0.0.0',
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    void app.close();
  });
}
