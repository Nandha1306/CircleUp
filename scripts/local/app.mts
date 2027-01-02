import { CallPushConsumer, sendCallPushes, sendMissedCalls } from '../../services/notifications/src/call-push';
import { EventAnnouncementOutbox } from '../../services/events/src/outbox';
import { AnnouncementConsumer } from '../../services/notifications/src/announcements';
import { PollInboxConsumer } from '../../services/notifications/src/poll-inbox';
import { ActivityConsumer } from '../../services/notifications/src/activity';
import { IdentityActivityGrpc } from '../../services/notifications/src/identity-activity-grpc';
import { AdultNoticeConsumer } from '../../services/notifications/src/adult-notice';
import { EligibleMembersGrpc } from '../../services/notifications/src/eligible-members-grpc';
import { pushIdentity, sendBrowserPushes } from '../../services/notifications/src/browser-push';
import { phonePush, sendPhonePushes } from '../../services/notifications/src/phone-push';
import { ArrivalConsumer } from '../../services/notifications/src/arrival-consumer';
import { ArrivalChecks } from '../../services/notifications/src/arrival-checks';
import { PaymentReminderConsumer } from '../../services/notifications/src/payment-reminders';
import { InviteEmails, inviteLetters, webAddress } from '../../services/notifications/src/invite-emails';
import { runStreamDelivery } from '../../services/notifications/src/stream';
import { localMailbox } from '../../services/notifications/src/delivery';
import { localInviteMailer } from './otp-delivery';
import { ReminderMembership } from '../../services/notifications/src/reminder-membership';
import { execFileSync } from 'node:child_process';
import { createECDH, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Agent } from 'node:https';
import { createSocket } from 'node:dgram';
import { createServer as probeServer } from 'node:net';
import { createServer as createViteServer } from 'vite';
import pg from 'pg';
import sharp from 'sharp';
import { TOTP, Secret } from 'otpauth';
import { startLocalProviders } from './providers';
import { webhookRelay } from './webhook-relay';
import { EventMembership } from '../../services/events/src/membership';
import { register as eventRoutes, readiness } from '../../services/events/src/routes';
import { registerDocs } from '../../services/events/src/swagger';
import { EventCalls } from '../../services/events/src/calls';
import { localGateway } from './gateway';
import { localDashboard } from './dashboard';
import { localRuntimeConfig } from './runtime-config';
// @ts-expect-error Shared with the plain-Node stop command, so it has no types.
import { owns } from './cleanup.mjs';
import { createService } from '../../packages/server';
import { register as adminRoutes } from '../../services/admin/src/routes';
import { startPhotoRpc } from '../../services/admin/src/photo-rpc';
import { PhotoRemovalConsumer, recordPreview } from '../../services/admin/src/photos';
import { recordMessageAccess } from '../../services/admin/src/message-reports';
import { findOrganization, listOrganizations, organizationsInRegion } from '../../services/admin/src/catalog';
import type { OrganizationCatalog } from '../../services/groups/src/organization-catalog';
import { register as mediaRoutes } from '../../services/media/src/routes';
import { register as notificationRoutes } from '../../services/notifications/src/routes';
import { register as expenseRoutes } from '../../services/expenses/src/routes';
import { createExpensePool } from '../../services/expenses/src/db';
import { migrateExpenses } from '../../services/expenses/src/migrate';
import { memberAccess } from '../../services/media/src/member-access';
import { GrpcMembership } from '../../services/media/src/membership-grpc';
import { GrpcPhotoPreviews } from '../../services/media/src/photo-preview-grpc';
import { ReservationStore } from '../../services/media/src/reservations';
import { PolicyStore } from '../../services/media/src/policies';
import { UploadStore } from '../../services/media/src/uploads';
import { AlbumStore } from '../../services/media/src/albums';
import { DeletionStore } from '../../services/media/src/deletions';
import { FolderStore } from '../../services/media/src/folders';
import { FilePrivateObjects } from '../../services/media/src/objects';
import { ImageWorker } from '../../services/media/src/image-worker';
import { ImageConsumer } from '../../services/media/src/image-consumer';
import { ValkeyEvents, OutboxDispatcher } from '../../services/media/src/outbox';
import { EventStream, identityStream, revocationGroup } from '../../packages/events/stream';
import { OutboxRepository } from '../../services/identity/src/events/repository';
import { OutboxPublisher } from '../../services/identity/src/events/publisher';
import { announceNewAdults } from '../../services/identity/src/guardians/turning-18';
import { RevocationRepository } from '../../services/realtime/src/events/repository';
import { RevocationConsumer } from '../../services/realtime/src/events/consumer';
import { closeDuePolls } from '../../services/events/src/poll-closing';
import { ProducerOutbox } from '../../packages/events/producer';

if (process.env.NODE_ENV === 'production') throw new Error('Local app cannot start in production');
const reuseTlsDirectory = process.env.CIRCLEUP_ANDROID_TLS_REUSE_DIR;
if (reuseTlsDirectory !== undefined && process.env.CIRCLEUP_ANDROID_USB !== '1') {
  throw new Error('Certificate reuse requires CIRCLEUP_ANDROID_USB=1');
}
if (reuseTlsDirectory !== undefined && !reuseTlsDirectory.trim()) {
  throw new Error('Certificate reuse requires a directory');
}

const runtimeConfig = localRuntimeConfig();
const { ports, projectName } = runtimeConfig;
const instance = randomUUID();

// Fail before provisioning if another application already owns the requested links.
for (const port of [
  ports.events,
  ports.member,
  ports.admin,
  ports.dashboard,
  ports.gateway,
  ports.webhook,
  ports.postgres,
  ports.valkey,
  ports.livekitHttp,
  ports.livekitTcp,
]) {
  await new Promise<void>((resolve, reject) => {
    const probe = probeServer();
    probe.once('error', () => reject(new Error('Local app TCP port is already in use: ' + port)));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve()));
  });
}

await new Promise<void>((resolve, reject) => {
  const probe = createSocket('udp4');
  probe.once('error', () => reject(new Error('Local app UDP port is already in use: ' + ports.livekitUdp)));
  probe.bind(ports.livekitUdp, '127.0.0.1', () => probe.close(() => resolve()));
});

Object.assign(process.env, {
  CIRCLEUP_LOCAL: '1',
  CIRCLEUP_LOCAL_DIRECTORY: resolve('.'),
  CIRCLEUP_LOCAL_MTLS: '1',
  EVENTS_LOCAL_FIXTURE: '1',
  REALTIME_LOCAL_FIXTURE: '1',
});

const directory = resolve('.tmp/local-app');
mkdirSync(directory, { recursive: true });

// Optional private settings for the demo, such as the Brevo key. Git ignores this file.
if (existsSync('.env.demo.local')) process.loadEnvFile('.env.demo.local');

// Read here, so bad Firebase credentials fail before Docker starts.
const phoneSender = phonePush();

// Without a Brevo key only demo addresses get an invitation email, on the local dashboard.
process.env.GROUPS_INVITE_EMAILS ??= 'local';

// Browsers subscribe to one key, so it must survive a restart.
if (!process.env.WEB_PUSH_PRIVATE_KEY) {
  const file = join(directory, 'web-push-key');
  if (!existsSync(file)) {
    const pair = createECDH('prime256v1');
    pair.generateKeys();
    // Leading zeros can be dropped from a key, so put them back.
    writeFileSync(file, pair.getPrivateKey('hex').padStart(64, '0'), { mode: 0o600 });
  }
  process.env.WEB_PUSH_PRIVATE_KEY = Buffer.from(readFileSync(file, 'utf8'), 'hex').toString('base64url');
}
process.env.WEB_PUSH_SUBJECT ??= 'mailto:admin@example.test';
const temporary = join(directory, 'temp');
mkdirSync(temporary, { recursive: true });
process.env.TEMP = temporary;
process.env.TMP = temporary;
// The key name is fixed because livekit.yaml repeats it. The secret is new for every run, shared only through this process and the container environment.
const liveKitKey = 'APIlocal';
const liveKitSecret = randomBytes(32).toString('base64url');

Object.assign(process.env, {
  CIRCLEUP_LIVEKIT_KEYS: `${liveKitKey}: ${liveKitSecret}`,
  LIVEKIT_API_KEY: liveKitKey,
  LIVEKIT_API_SECRET: liveKitSecret,
  LIVEKIT_API_URL: `http://127.0.0.1:${ports.livekitHttp}`,
  CALLS_SIGNALING_URL: `ws://127.0.0.1:${ports.livekitHttp}`,
  CIRCLEUP_LOCAL_POSTGRES_PORT: String(ports.postgres),
  CIRCLEUP_LOCAL_VALKEY_PORT: String(ports.valkey),
  CIRCLEUP_LOCAL_LIVEKIT_HTTP_PORT: String(ports.livekitHttp),
  CIRCLEUP_LOCAL_LIVEKIT_TCP_PORT: String(ports.livekitTcp),
  CIRCLEUP_LOCAL_LIVEKIT_UDP_PORT: String(ports.livekitUdp),
});

const liveKitWebhookUrl = 'http://host.docker.internal:18445';
const liveKitTemplate = readFileSync('scripts/local/livekit.yaml', 'utf8');

if ((liveKitTemplate.match(/http:\/\/host\.docker\.internal:18445/g) ?? []).length !== 1) {
  throw Error('Local LiveKit webhook template is invalid');
}

const liveKitConfig = join(temporary, `livekit-${randomUUID()}.yaml`);
writeFileSync(
  liveKitConfig,
  liveKitTemplate
    .replace(liveKitWebhookUrl, `http://host.docker.internal:${ports.webhook}`)
    .replace('tcp_port: 7881', `tcp_port: ${ports.livekitTcp}`)
    .replace('udp_port: 7882', `udp_port: ${ports.livekitUdp}`),
);
process.env.CIRCLEUP_LOCAL_LIVEKIT_CONFIG = resolve(liveKitConfig);

// Refuse to adopt another checkout's resources, even when its ports are currently free.
const dockerRead = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const existingIds = dockerRead('ps', '-aq', '--filter', `label=com.docker.compose.project=${projectName}`);
for (const id of existingIds.split(/\s+/).filter(Boolean)) {
  const [container] = JSON.parse(dockerRead('inspect', id));
  if (!owns(container.Config.Labels, resolve('.'))) {
    throw Error('Compose project belongs to another runtime: ' + projectName);
  }
}

// Persist before provisioning so a failed startup can still be cleaned up safely.
writeFileSync(join(directory, 'runtime.json'), JSON.stringify({
  pid: process.pid,
  instance,
  directory: resolve('.'),
  container: null,
  projectName,
  ports,
}));

execFileSync('docker', [
  'compose', '--project-name', projectName, '-f', 'scripts/local/compose.yaml', 'up', '-d', '--wait',
], {
  stdio: 'inherit',
  timeout: 120_000,
});

const base = `postgres://local_app:local-development-only@127.0.0.1:${ports.postgres}/`;
const bootstrap = new pg.Pool({ connectionString: base + 'circleup_local_identity' });

try {
  for (const name of [
    'identity',
    'groups',
    'location',
    'realtime',
    'media',
    'notifications',
    'expenses',
    'calls',
    'events',
    'admin',
  ]) {
    const database = 'circleup_' + name;

    if (
      !(await bootstrap.query('SELECT 1 FROM pg_database WHERE datname=$1', [database])).rowCount
    ) {
      await bootstrap.query('CREATE DATABASE "' + database + '"');
    }
  }
} finally {
  await bootstrap.end();
}

Object.assign(process.env, {
  IDENTITY_DATABASE_URL: base + 'circleup_identity',
  GROUPS_TEST_URL: base + 'circleup_groups',
  LOCATION_TEST_URL: base + 'circleup_location',
  CALLS_TEST_URL: base + 'circleup_calls',
  REALTIME_DATABASE_URL: base + 'circleup_realtime',
  EXPENSES_DATABASE_URL: base + 'circleup_expenses',
  EVENTS_VALKEY_URL: `redis://127.0.0.1:${ports.valkey}`,
  REALTIME_TICKETS_URL: `redis://127.0.0.1:${ports.valkey}/1`,
  REALTIME_REPLAY_URL: `redis://127.0.0.1:${ports.valkey}/2`,
});

const adminPool = new pg.Pool({ connectionString: base + 'circleup_admin' });
const organizations: OrganizationCatalog = {
  get: id => findOrganization(adminPool, id),
  list: async region => region
    ? organizationsInRegion(adminPool, region)
    : (await listOrganizations(adminPool)).items,
};

const providers = await startLocalProviders({
  organizations,
  webOrigin: `http://localhost:${ports.member}`,
  adminWebOrigin: `http://localhost:${ports.admin}`,
  // Local Media publishes to its own queue database; the group feed must read it there.
  mediaValkeyUrl: `redis://127.0.0.1:${ports.valkey}/3`,
  ...(reuseTlsDirectory !== undefined ? { reuseCertificateDirectory: reuseTlsDirectory } : {}),
});

process.env.EXPENSES_GROUPS_TARGET = 'localhost:' + providers.membershipPort;
process.env.EXPENSES_GROUPS_TLS_DIR = providers.memberTls;
const expensePool = createExpensePool();

try {
  await migrateExpenses(expensePool);
} finally {
  await expensePool.end();
}

const expenses = createService('expenses', expenseRoutes);
const mediaPool = new pg.Pool({ connectionString: base + 'circleup_media' });
const eventPool = new pg.Pool({ connectionString: base + 'circleup_events' });
const notificationPool = new pg.Pool({ connectionString: base + 'circleup_notifications' });

/** Apply each new SQL file once, in order. */
async function migrate(pool: pg.Pool, folder: string) {
  await pool.query('CREATE TABLE IF NOT EXISTS local_migrations(name text PRIMARY KEY)');

  for (const file of readdirSync(folder)
    .filter(file => file.endsWith('.sql'))
    .sort()) {
    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      // The personal preview applied these exact files before polls took slot 002.
      const previousName = folder === 'services/events/migrations'
        ? new Map([
          ['003_announce.sql', '002_announce.sql'],
          ['004_announcement_group_rate.sql', '003_announcement_group_rate.sql'],
        ]).get(file) : undefined;
      if (!(await client.query('SELECT 1 FROM local_migrations WHERE name IN ($1,$2)', [file, previousName ?? file])).rowCount) {
        // Strip only standalone transaction delimiters from these checked-in migrations.
        const sql = readFileSync(join(folder, file), 'utf8').replace(
          /^\s*(?:BEGIN|COMMIT);\s*$/gim,
          '',
        );

        await client.query(sql);
        await client.query('INSERT INTO local_migrations(name) VALUES($1)', [file]);
      }

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}

await migrate(eventPool, 'services/events/migrations');
await migrate(mediaPool, 'services/media/migrations');
await migrate(notificationPool, 'services/notifications/migrations');
await migrate(adminPool, 'services/admin/migrations');
const adminService = createService('admin', app => adminRoutes(app, { pool: adminPool }));

// Local Media identifies itself with this certificate to Groups and to Admin.
const mediaCertificate = {
  caPath: join(providers.memberTls, 'ca.pem'),
  certPath: join(providers.memberTls, 'cert.pem'),
  keyPath: join(providers.memberTls, 'key.pem'),
};
const peer = new GrpcMembership({
  address: 'localhost:' + providers.membershipPort,
  ...mediaCertificate,
});

process.env.ADMIN_PHOTO_PREVIEW_TLS_DIR = providers.tls;
process.env.ADMIN_PHOTO_PREVIEW_CLIENT_FINGERPRINTS = new X509Certificate(
  readFileSync(mediaCertificate.certPath),
).fingerprint256;
process.env.ADMIN_MESSAGE_REPORT_CLIENT_FINGERPRINTS = new X509Certificate(
  readFileSync(join(process.env.GROUPS_IDENTITY_TLS_DIR!, 'cert.pem')),
).fingerprint256;
const photoRpc = await startPhotoRpc(
  (adminId, photoId) => recordPreview(adminPool, adminId, photoId),
  0,
  access => recordMessageAccess(adminPool, access),
);
process.env.GROUPS_ADMIN_REPORT_ADDRESS = 'localhost:' + photoRpc.port;
process.env.GROUPS_ADMIN_REPORT_TLS_DIR = process.env.GROUPS_IDENTITY_TLS_DIR;
const previews = new GrpcPhotoPreviews({
  address: 'localhost:' + photoRpc.port,
  ...mediaCertificate,
});

await peer.ready();
const objects = new FilePrivateObjects(join(directory, 'objects'));
const uploads = new UploadStore(mediaPool, objects);
const reservations = new ReservationStore(mediaPool);
const events = new ValkeyEvents(`redis://127.0.0.1:${ports.valkey}/3`);
const dispatcher = new OutboxDispatcher(mediaPool, events);

const images = new ImageConsumer(
  mediaPool,
  events,
  new ImageWorker(mediaPool, objects),
  'local-' + randomUUID(),
);

await images.ready();

const media = createService('media', app =>
  mediaRoutes(app, {
    store: reservations,
    policies: new PolicyStore(mediaPool),
    uploads,
    albums: new AlbumStore(mediaPool, objects),
    // Without this store, Media answers every delete request with 503.
    deletions: new DeletionStore(mediaPool),
    folders: new FolderStore(mediaPool),
    // Download my data and account deletion read this member's photos directly.
    pool: mediaPool,
    access: memberAccess(peer),
    previews,
    outbox: dispatcher,
    membershipPeer: peer,
  }),
);

process.env.DATABASE_URL = base + 'circleup_notifications';
process.env.IDENTITY_NOTIFICATION_TLS_DIR = providers.notificationTls;
const eventPeer = new EventMembership('localhost:' + providers.membershipPort, providers.memberTls);

const eventCalls = providers.callsControl
  ? new EventCalls(providers.callsControl.target, {
      caPath: join(providers.callsControl.tlsDirectory, 'ca.pem'),
      certPath: join(providers.callsControl.tlsDirectory, 'cert.pem'),
      keyPath: join(providers.callsControl.tlsDirectory, 'key.pem'),
    })
  : undefined;

const eventApp = createService(
  'events',
  app => {
    app.addHook('onClose', async () => {
      eventPeer.close();
      eventCalls?.close();
    });

    eventRoutes(app, eventPool, eventPeer, eventCalls);
    registerDocs(app);
  },
  readiness(eventPool, eventPeer),
);

const eventUrl = (await eventApp.listen({ host: providers.fixtureHost, port: ports.events }))
  .replace('http:', 'https:')
  .replace('0.0.0.0', '127.0.0.1');

const notifications = createService('notifications', notificationRoutes);

const address = async (app: typeof media) =>
  (await app.listen({ host: '127.0.0.1', port: 0 })).replace('http:', 'https:');

const urls = {
  ...providers.urls,
  calls: providers.callsUrl!,
  events: eventUrl,
  expenses: await address(expenses),
  media: await address(media),
  notifications: await address(notifications),
  admin: await address(adminService),
};

const gateway = localGateway(urls, providers.tls, providers.clientTls, ports.gateway);
writeFileSync(join(directory, 'runtime.json'), JSON.stringify({
  pid: process.pid, instance, directory: resolve('.'), container: gateway.container, projectName, ports,
}));
if (process.env.CIRCLEUP_ANDROID_USB === '1') {
  // Export only the public local CA. Private keys and member credentials stay private.
  writeFileSync(join(directory, 'android-development-ca.crt'), readFileSync(join(providers.tls, 'ca.pem')));
  writeFileSync(join(directory, 'android-usb.json'), JSON.stringify({
    gatewayBaseUrl: gateway.origin + '/v1',
    publicCaFile: join(directory, 'android-development-ca.crt'),
    gatewayReverse: `adb reverse tcp:${ports.gateway} tcp:${ports.gateway}`,
    metroReverse: 'adb reverse tcp:8081 tcp:8081',
    physicalPhoneAccepted: false,
  }, null, 2));
}

const relay = webhookRelay(
  ports.webhook,
  () => gateway.origin,
  readFileSync(join(providers.tls, 'ca.pem')),
);

process.once('uncaughtException', error => {
  console.error(error.message);

  try {
    gateway.close();
  } finally {
    process.exit(1);
  }
});

const revocations = new EventStream(
  process.env.EVENTS_VALKEY_URL!,
  identityStream,
  revocationGroup,
);

await revocations.ready();
await revocations.group();
const publisher = new OutboxPublisher(new OutboxRepository(providers.identityPool), revocations);

const consumer = new RevocationConsumer(
  new RevocationRepository(providers.realtimePool),
  revocations,
  'local-app',
);

const expensePublisherPool = createExpensePool();
const expenseEvents = new EventStream(process.env.EVENTS_VALKEY_URL!, 'expenses.events');
const expensePublisher = new ProducerOutbox(expensePublisherPool, 'expenses');
const reminderMembership = new ReminderMembership(
  'localhost:' + providers.membershipPort,
  providers.memberTls,
);
await reminderMembership.ready();
const paymentReminders = new PaymentReminderConsumer(
  process.env.EVENTS_VALKEY_URL!,
  (groupId, senderId, recipientId) => reminderMembership.canDeliver(groupId, senderId, recipientId),
);
const pollEvents = new EventStream(process.env.EVENTS_VALKEY_URL!, 'events.events');
const pollPublisher = new ProducerOutbox(eventPool, 'events');
const announcements = new EventStream(process.env.EVENTS_VALKEY_URL!, 'events.events');
const announcementOutbox = new EventAnnouncementOutbox(eventPool);
const eligibleMembers = new EligibleMembersGrpc({
  address: 'localhost:' + providers.membershipPort,
  caPath: join(providers.notificationTls, 'ca.pem'),
  certPath: join(providers.notificationTls, 'cert.pem'),
  keyPath: join(providers.notificationTls, 'key.pem'),
});
await eligibleMembers.ready();
const identityActivity = new IdentityActivityGrpc({
  address: process.env.MEMBER_IDENTITY_TARGET!,
  caPath: join(providers.notificationTls, 'ca.pem'),
  certPath: join(providers.notificationTls, 'cert.pem'),
  keyPath: join(providers.notificationTls, 'key.pem'),
});
await identityActivity.ready();
const eventMembers = {
  currentMembers: (groupId: string, causedBy?: string) =>
    eligibleMembers.currentMembers(groupId, causedBy),
};
const inbox = new AnnouncementConsumer(
  process.env.EVENTS_VALKEY_URL!,
  (groupId, causedBy) => eventMembers.currentMembers(groupId, causedBy),
  data => announcementOutbox.canDeliverReminder(data),
);
const pollInbox = new PollInboxConsumer(process.env.EVENTS_VALKEY_URL!, (groupId, causedBy) => eligibleMembers.currentMembers(groupId, causedBy));
const callMembers = (groupId: string, callerId: string) => eligibleMembers.currentMembers(groupId, callerId, false);
const callPush = phoneSender ? new CallPushConsumer(process.env.EVENTS_VALKEY_URL!, callMembers) : undefined;
// Media publishes to database 3 in the local app; Expenses publishes to database 0.
const activity = (['expenses', 'media', 'groups'] as const).map(source => new ActivityConsumer(
  source === 'media' ? `${process.env.EVENTS_VALKEY_URL}/3` : process.env.EVENTS_VALKEY_URL!,
  source,
  (groupId, causedBy) => eligibleMembers.currentMembers(groupId, causedBy),
  source === 'groups'
    ? {
        isOwner: (groupId, userId) => eligibleMembers.isOwner(groupId, userId),
        parents: childId => identityActivity.parents(childId),
        inviteRecipient: async inviteId => {
          const email = await eligibleMembers.inviteRecipient(inviteId);
          return email ? identityActivity.accountForEmail(email) : undefined;
        },
      }
    : {},
));
// Saves photo removals in the Audit page and closes their reports.
const photoRemovals = new PhotoRemovalConsumer(`${process.env.EVENTS_VALKEY_URL}/3`, adminPool);
const adultNotices = new AdultNoticeConsumer(process.env.EVENTS_VALKEY_URL!);
// Local Identity trusts the Groups workload certificate; Groups and Location trust Notifications.
const arrivalChecks = new ArrivalChecks({
  location: 'localhost:' + providers.arrivalRpcPort,
  groups: 'localhost:' + providers.membershipPort,
  identity: process.env.MEMBER_IDENTITY_TARGET!,
  tlsDirectory: providers.notificationTls,
  identityTlsDirectory: providers.memberTls,
});
const arrivals = new ArrivalConsumer(
  process.env.EVENTS_VALKEY_URL!,
  (groupId, causedBy) => eligibleMembers.currentMembers(groupId, causedBy),
  arrivalChecks,
);
let workerStatus = 'running';

expensePublisherPool.on('error', () => {
  workerStatus = 'retrying a dependency';
});

let stopped = false;

const worker = (async () => {
  let ticks = 0;

  while (!stopped) {
    try {
      await publisher.tick();
      await consumer.tick();
      await dispatcher.flush();
      await images.tick();
      await expensePublisher.ready();
      await expenseEvents.ready();
      await expensePublisher.tick(body => expenseEvents.publish(body));
      await paymentReminders.tick();
      await closeDuePolls(eventPool);
      await pollPublisher.ready();
      await pollEvents.ready();
      await pollPublisher.tick(body => pollEvents.publish(body));

      if (++ticks % 100 === 0) {
        await reservations.expireReservations();
        await uploads.cleanupExpired();
        await announceNewAdults(providers.identityPool);
      }

      await announcementOutbox.scheduleReminders();
      await announcementOutbox.tick(async body => {
        await announcements.ready();
        await announcements.publish(body);
      });
      await inbox.tick();
      await pollInbox.tick();
      await arrivals.tick();
      for (const consumer of activity) await consumer.tick();
      await photoRemovals.tick();
      await adultNotices.tick();
      workerStatus = 'running';
    } catch {
      workerStatus = 'retrying a dependency';
    }

    await new Promise(resolve => setTimeout(resolve, 250));
  }
})();

// Its own loop: a slow or missing internet connection must not hold up the other workers.
const browserPush = (async () => {
  const identity = pushIdentity()!;

  while (!stopped) {
    await sendBrowserPushes(identity).catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
})();

// Off unless PHONE_PUSH_ENABLED=1 and a Firebase service account file are set.
const phonePushes = (async () => {
  while (phoneSender && !stopped) {
    await sendPhonePushes(phoneSender).catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
})();

// Inbox batches can wait on many devices; they must not consume the call's ring window.
const callPushes = (async () => {
  while (phoneSender && callPush && !stopped) {
    await callPush.tick().catch(() => {});
    await sendCallPushes(phoneSender, callMembers).catch(() => {});
    await sendMissedCalls(phoneSender).catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 500));
  }
})();

const accounts = [
  { email: 'nandha.demo@example.test', name: 'Nandha · local admin' },
  { email: 'pavi.demo@example.test', name: 'Pavi · local member' },
  { email: 'mohan.demo@example.test', name: 'Mohan · local member' },
];

// Reset OTP cooldown only for reserved fixture accounts in this launcher's own database.
await providers.identityPool.query(
  'DELETE FROM identity.email_challenges WHERE email=ANY($1::text[])',
  [accounts.map(account => account.email)],
);

const originalFetch = globalThis.fetch;
globalThis.fetch = providers.trustedFetch;
const secret = new Secret({ size: 20 });
const authenticator = new TOTP({ secret });

try {
  const members = [];
  for (const account of accounts) {
    const member = await providers.nativeLogin(account.email, { displayName: account.name });
    // Reserved fixtures can already exist in the persistent local database.
    await member.profile(account.name);
    members.push(member);
  }
  const owner = members[0];
  writeFileSync(
    providers.adminGrantsFile,
    JSON.stringify([
      {
        accountId: owner.identity!.userId,
        secret: secret.base32,
        grants: [
          'identity',
          'groups',
          'location',
          'media',
          'calls',
          'expenses',
          'events',
          'users.read',
          'users.moderate',
          'groups.read',
          'groups.moderate',
          'reports',
          'places',
          'organizations',
        ].map(domain => ({
          domain,
          type: 'global',
        })),
      },
    ]),
  );
  const listed = await providers.api(owner, urls.groups, '/v1/groups');
  let circle = listed.body.items.find((item: { name: string }) => item.name === 'CircleUp demo');
  if (!circle)
    circle = (
      await providers.api(owner, urls.groups, '/v1/groups', 'POST', { name: 'CircleUp demo' })
    ).body;

  for (const member of members.slice(1)) {
    const mine = await providers.api(member, urls.groups, '/v1/groups');
    if (mine.body.items.some((item: { id: string }) => item.id === circle.id)) continue;

    const invite = await providers.api(
      owner,
      urls.groups,
      `/v1/groups/${circle.id}/invites`,
      'POST',
      { channel: 'email', email: member.identity!.email },
    );

    const joined = await providers.api(
      member,
      urls.groups,
      '/v1/groups/invites/response',
      'POST',
      { decision: 'accept' },
      invite.body.link,
    );

    if (joined.status !== 204) throw new Error('Local demo join failed');
  }
  // This reserved fixture admin is reprovisioned before any browser listener starts.
  await providers.identityPool.query('DELETE FROM identity.admin_mfa_state WHERE account_id=$1', [
    owner.identity!.userId,
  ]);

  const elevated = await providers.trustedFetch(urls.identity + '/v1/auth/admin/session', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + (await owner.access()),
      'X-CircleUp-Client': 'mobile',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ code: authenticator.generate() }),
  });

  if (!elevated.ok) throw new Error('Local admin provisioning failed');
  const adminToken = (await elevated.json()).accessToken;

  const adminHeaders = {
    Authorization: 'Bearer ' + adminToken,
    'Content-Type': 'application/json',
    'Idempotency-Key': randomUUID(),
  };

  const policyPath = '/v1/admin/policies/media';

  const current = await (
    await providers.trustedFetch(urls.media + policyPath + '?scopeType=global', {
      headers: adminHeaders,
    })
  ).json();

  const enabled = await providers.trustedFetch(urls.media + policyPath, {
    method: 'PUT',
    headers: adminHeaders,
    body: JSON.stringify({
      scope: { type: 'global' },
      expectedVersion: current.version,
      values: { ...current.values, enabled: true },
      reason: 'Enable isolated local demonstration',
    }),
  });

  if (!enabled.ok) throw new Error('Local Media activation failed');

  const { body: map } = await providers.api(owner, urls.location, `/v1/groups/${circle.id}/location`);
  const pins = map.pins as { position: { label?: string } }[];

  // A public spot in Chennai, added once rather than on every start.
  if (!pins.some(pin => pin.position.label === 'Demo meeting point')) {
    await providers.api(owner, urls.location, `/v1/groups/${circle.id}/location/pins`, 'POST', {
      latitude: 13.05,
      longitude: 80.2824,
      label: 'Demo meeting point',
    });
  }

  const existing = await (
    await providers.trustedFetch(urls.media + `/v1/groups/${circle.id}/photos`, {
      headers: { Authorization: 'Bearer ' + (await owner.access()) },
    })
  ).json();

  if (!existing.items?.length) {
    const bytes = await sharp({
      create: { width: 400, height: 240, channels: 3, background: '#d8c7ad' },
    })
      .png()
      .toBuffer();

    const reservation = await providers.trustedFetch(
      urls.media + `/v1/groups/${circle.id}/photos`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + (await owner.access()),
          'Content-Type': 'application/json',
          'Idempotency-Key': randomUUID(),
        },
        body: JSON.stringify({
          contentType: 'image/png',
          bytes: bytes.length,
          caption: 'Local sample image',
        }),
      },
    );

    if (reservation.status !== 201) throw new Error('Local sample reservation failed');
    const grant = await reservation.json();

    const upload = await providers.trustedFetch(
      urls.media + `/v1/groups/${circle.id}/photos/${grant.photoId}/upload`,
      {
        method: 'PUT',
        headers: {
          Authorization: 'Bearer ' + (await owner.access()),
          'Content-Type': 'image/png',
          'Upload-Token': grant.uploadToken,
        },
        body: bytes as unknown as BodyInit,
      },
    );

    if (upload.status !== 204) throw new Error('Local sample upload failed');

    const complete = await providers.trustedFetch(
      urls.media + `/v1/groups/${circle.id}/photos/${grant.photoId}/complete`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + (await owner.access()),
          'Idempotency-Key': randomUUID(),
        },
      },
    );

    if (complete.status !== 202) throw new Error('Local sample completion failed');
  }

  await providers.identityPool.query('DELETE FROM identity.admin_mfa_state WHERE account_id=$1', [
    owner.identity!.userId,
  ]);

  for (const member of members)
    await notificationPool.query(
      `INSERT INTO notifications(user_id,kind,title,group_id)
    SELECT $1,'local.demo','Welcome to your local CircleUp workspace',$2
    WHERE NOT EXISTS(SELECT 1 FROM notifications WHERE user_id=$1 AND kind='local.demo')`,
      [member.identity!.userId, circle.id],
    );
} finally {
  globalThis.fetch = originalFetch;
}

await providers.identityPool.query(
  'DELETE FROM identity.email_challenges WHERE email=ANY($1::text[])',
  [accounts.map(account => account.email)],
);

providers.mailbox.clear();

const proxy = {
  '^/docs(?:/|$)': { target: eventUrl, changeOrigin: true, agent: new Agent(providers.clientTls) },
  '/v1': {
    target: gateway.origin,
    changeOrigin: true,
    ws: true,
    agent: new Agent({ ca: providers.ca }),
  },
};

// Vite servers that share one cache overwrite it, and the page then stays blank.
const web = await createViteServer({
  configFile: false,
  root: 'apps/web',
  mode: 'member',
  cacheDir: resolve('node_modules/.vite/local-web'),
  optimizeDeps: { include: ['react/jsx-dev-runtime'] },
  server: {
    host: '127.0.0.1',
    port: ports.member,
    strictPort: true,
    proxy,
    fs: { allow: [resolve('.')] },
  },
});

const admin = await createViteServer({
  configFile: false,
  root: 'apps/admin',
  mode: 'desktop-local',
  cacheDir: resolve('node_modules/.vite/local-admin'),
  server: {
    host: '127.0.0.1',
    port: ports.admin,
    strictPort: true,
    proxy,
    fs: { allow: [resolve('.')] },
  },
});

await web.listen();
await admin.listen();

// The mailbox opens only in an explicit development or test mode.
process.env.NODE_ENV ??= 'development';
const inviteMailbox = localMailbox();
const inviteAddresses = new InviteEmails(
  'localhost:' + providers.membershipPort,
  providers.notificationTls,
);
const inviteStop = new AbortController();

// Its own loop: a slow mail provider must not hold up the other workers.
const inviteEmails = (async () => {
  while (!inviteStop.signal.aborted) {
    await runStreamDelivery(
      process.env.EVENTS_VALKEY_URL!,
      'local-app-' + instance,
      {
        kind: 'invite.created',
        recipient: async () => undefined,
        resolve: inviteLetters(
          id => inviteAddresses.find(id),
          webAddress(`http://localhost:${ports.member}`),
        ),
        mail: localInviteMailer(inviteMailbox, process.env),
      },
      inviteStop.signal,
    ).catch(() => {});
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
})();

const dashboard = await localDashboard({
  instance,
  port: ports.dashboard,
  memberPort: ports.member,
  adminPort: ports.admin,
  mailbox: providers.mailbox,
  invitations: inviteMailbox,
  authenticator,
  accounts,
  workerStatus: () => workerStatus,
});

writeFileSync(
  join(directory, 'runtime.json'),
  JSON.stringify({
    pid: process.pid,
    instance,
    directory: resolve('.'),
    container: gateway.container,
    projectName,
    ports,
    composeEnvironment: {
      CIRCLEUP_LOCAL_LIVEKIT_CONFIG: process.env.CIRCLEUP_LOCAL_LIVEKIT_CONFIG,
    },
  }),
);

console.log(
  `LOCAL_APP_READY http://localhost:${ports.dashboard} | member http://localhost:${ports.member} | admin http://localhost:${ports.admin}`,
);

let closing = false;

/** Stop workers and browser listeners before closing service database connections. */
async function close() {
  if (closing) return;
  closing = true;
  stopped = true;
  await worker;
  await browserPush;
  await phonePushes;
  await callPushes;
  callPush?.close();
  inviteStop.abort();
  await inviteEmails;
  inviteAddresses.close();
  expenseEvents.close();
  paymentReminders.close();
  reminderMembership.close();
  pollEvents.close();
  await expensePublisherPool.end();
  arrivals.close();
  arrivalChecks.close();
  announcements.close(); inbox.close(); pollInbox.close(); eligibleMembers.close();
  for (const consumer of activity) consumer.close();
  identityActivity.close();
  photoRemovals.close();
  adultNotices.close();
  await Promise.all([web.close(), admin.close()]);
  await new Promise<void>(resolve => dashboard.close(() => resolve()));
  relay.close();
  gateway.close();
  await Promise.all([eventApp.close(), notifications.close(), media.close(), expenses.close()]);
  peer.close();
  previews.close();
  photoRpc.server.forceShutdown();
  revocations.close();
  await events.close();
  await eventPool.end();
  await notificationPool.end();
  await adminService.close();
  await adminPool.end();
  await mediaPool.end();
  await providers.close();
}

for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    void close().then(() => process.exit(0));
  });

if (process.env.APP_US_033_ACCEPTANCE === '1') {
  const acceptanceExpenses = createExpensePool();
  try {
    const { verifyParentPayments } = await import('../../tests/acceptance/parent-payment-live');
    await verifyParentPayments(providers, gateway.origin, acceptanceExpenses);
  } finally {
    await acceptanceExpenses.end();
    await close();
  }
} else if (process.env.APP_US_032_ACCEPTANCE === '1') {
  try {
    const { verifyExpenseEditDelete } = await import('../../tests/acceptance/expense-edit-delete-live');
    await verifyExpenseEditDelete(providers, gateway.origin);
  } finally {
    await close();
  }
} else if (process.env.APP_US_035_ACCEPTANCE === '1') {
  try {
    const { verifyPaymentReminders } = await import('../../tests/acceptance/payment-reminders-live');
    await verifyPaymentReminders(providers, gateway.origin, notificationPool);
  } finally {
    await close();
  }
} else if (process.env.APP_US_034_ACCEPTANCE === '1') {
  const acceptanceExpenses = createExpensePool();
  try {
    const { verifyTeacherSplits } = await import('../../tests/acceptance/teacher-splits-live');
    await verifyTeacherSplits(providers, gateway.origin, acceptanceExpenses);
  } finally {
    await acceptanceExpenses.end();
    await close();
  }
} else if (process.env.CU060_ACCEPTANCE === '1') {
  try {
    const { verifyPollWinner } = await import('../../tests/acceptance/poll-winner-live');
    await verifyPollWinner(providers, gateway.origin, eventPool);
  } finally {
    await close();
  }
} else if (process.env.CU075_ACCEPTANCE === '1') {
  try {
    const { verifyPollClosing } = await import('../../tests/acceptance/poll-closing-live');
    await verifyPollClosing(providers, gateway.origin, eventUrl, eventPool);
  } finally {
    await close();
  }
} else if (process.env.CU075_INBOX_ACCEPTANCE === '1') {
  try {
    const { verifyPollInbox } = await import('../../tests/acceptance/poll-inbox-live');
    await verifyPollInbox(providers, gateway.origin);
  } finally {
    await close();
  }
} else if (process.env.CU074_ACCEPTANCE === '1') {
  try {
    const { verifyPolls } = await import('../../tests/acceptance/polls-live');
    await verifyPolls(providers, gateway.origin, eventUrl);
  } finally {
    await close();
  }
} else if (process.env.CU032_ACCEPTANCE === '1') {
  try {
    const { verifyPhotoDeletion } = await import('../../tests/acceptance/photo-deletion');
    await verifyPhotoDeletion(providers, gateway.origin);
  } finally {
    await close();
  }
} else if (process.env.CU122_ACCEPTANCE === '1') {
  try {
    const { verifyScreens } = await import('../../tests/acceptance/event-screens');
    await verifyScreens(providers, gateway.origin);
  } finally {
    await close();
  }
} else if (process.env.CU058_ACCEPTANCE === '1') {
  try {
    const { verifyEvents } = await import('../../tests/acceptance/events-live');
    await verifyEvents(providers, gateway.origin, eventUrl, eventMembers);
  } finally {
    await close();
  }
}
if (process.env.NODE_ENV === 'test' && process.env.ADMIN_USERS_ACCEPTANCE === '1') {
  try {
    const { verifyAdminUsers } = await import('../../tests/acceptance/admin-users-live');
    await verifyAdminUsers(providers, gateway.origin);
  } finally {
    await close();
  }
}
