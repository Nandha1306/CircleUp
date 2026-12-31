import { publishPolicy } from '../../services/identity/src/events/publisher.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { request } from 'node:https';
import { generateKeyPair, exportSPKI } from 'jose';
import { ProfileService } from '../../services/identity/src/profile.js';
import { GuardianRepository } from '../../services/identity/src/guardians/repository.js';
import { GuardianService } from '../../services/identity/src/guardians/service.js';
import {
  PostgresDisplayNames,
  PostgresProfileRepository,
} from '../../services/identity/src/profile-repository.js';
import pg from 'pg';
import { createService } from '../../packages/server/index.js';
import { register as identityRoutes } from '../../services/identity/src/routes.js';
import { register as groupRoutes } from '../../services/groups/src/routes.js';
import type { OrganizationCatalog } from '../../services/groups/src/organization-catalog.js';
import { register as locationRoutes } from '../../services/location/src/routes.js';
import { arrivalEventIsCurrent } from '../../services/location/src/arrival-alert.js';
import { startArrivalRpc } from '../../services/location/src/arrival-rpc.js';
import { register as callRoutes } from '../../services/calls/src/routes.js';
import { createIdentityPool } from '../../services/identity/src/registration/database.js';
import { migrateIdentity } from '../../services/identity/src/registration/migrate.js';
import { IdentityPolicies } from '../../services/identity/src/policies.js';
import { RegistrationService } from '../../services/identity/src/registration/service.js';
import { PostgresRegistrationRepository } from '../../services/identity/src/registration/repository.js';
import { localOtpDelivery } from './otp-delivery.js';
import { FakeOtpMailbox } from '../../services/identity/src/otp-delivery.js';
import { SessionService } from '../../services/identity/src/sessions/service.js';
import { SessionRepository } from '../../services/identity/src/sessions/repository.js';
import { AccessTokens } from '../../services/identity/src/sessions/tokens.js';
import { EligibilityService } from '../../services/identity/src/eligibility/service.js';
import { PostgresEligibilityAccounts } from '../../services/identity/src/eligibility/repository.js';
import { startEligibility } from '../../services/identity/src/eligibility/server.js';
import { getPool } from '../../services/groups/src/db.js';
import { startMembership } from '../../services/groups/src/membership.js';
import { localCertificates } from './certificates.js';
import * as grpc from '@grpc/grpc-js';
import { migrateDomain } from '../../packages/events/domain-migrate.js';
import { ProducerOutbox } from '../../packages/events/producer.js';
import { EventStream } from '../../packages/events/stream.js';
import { PublicActorVerifier } from '../../services/realtime/src/auth.js';
import {
  ValkeyTickets,
  TicketService,
  revocationLookup,
} from '../../services/realtime/src/tickets.js';
import { ValkeyReplay } from '../../services/realtime/src/replay.js';
import { createRealtime } from '../../services/realtime/src/app.js';
import { MembershipClient } from '../../services/realtime/src/membership.js';
import { GroupFeed, groupFeedName } from '../../services/realtime/src/group-feed.js';
import { realtimePool, migrateRealtime } from '../../services/realtime/src/events/database.js';
import { MemberSession } from '../../packages/member-ui/session.js';
import { AdminService } from '../../services/identity/src/admin.js';
import { TeacherService } from '../../services/identity/src/teachers.js';
import { AccountDeletions } from '../../services/identity/src/deletions.js';

/** Ask the system for a port that is free right now. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);

    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

/** Share actual feature providers between local development and isolated acceptance; email and certificates are local fixtures. */
export async function startLocalProviders(
  options: {
    webOrigin?: string;
    adminWebOrigin?: string;
    reuseCertificateDirectory?: string;
    organizations?: OrganizationCatalog;
    /** Where Media publishes, when it is not the shared events queue. */
    mediaValkeyUrl?: string;
  } = {},
) {
  if (process.env.NODE_ENV === 'production')
    throw new Error('Local providers cannot run in production');
  if (options.reuseCertificateDirectory !== undefined && process.env.CIRCLEUP_ANDROID_USB !== '1') {
    throw new Error('Certificate reuse requires the local Android USB mode');
  }
  const saved = new Map<string, string | undefined>();

  /** Set a variable and remember its old value so it can be restored. */
  const setEnvironment = (name: string, value: string) => {
    if (!saved.has(name)) saved.set(name, process.env[name]);
    process.env[name] = value;
  };

  const certificate = options.reuseCertificateDirectory
    ? localCertificates(options.reuseCertificateDirectory, true)
    : localCertificates();
  const tls = mkdtempSync(join(tmpdir(), 'circleup-a05-'));
  writeFileSync(join(tls, 'key.pem'), certificate.read('server-key.pem'));
  writeFileSync(join(tls, 'cert.pem'), certificate.read('server.pem'));
  writeFileSync(join(tls, 'ca.pem'), certificate.read('ca.pem'));
  const groupTls = mkdtempSync(join(tmpdir(), 'circleup-a05-group-'));
  const locationTls = mkdtempSync(join(tmpdir(), 'circleup-a05-location-'));

  for (const [file, from] of [
    ['key.pem', 'groups-key.pem'],
    ['cert.pem', 'groups.pem'],
    ['ca.pem', 'ca.pem'],
  ]) {
    writeFileSync(join(groupTls, file), certificate.read(from));
  }
  const notificationTls = mkdtempSync(join(tmpdir(), 'circleup-a05-notifications-'));
  for (const [file, from] of [
    ['key.pem', 'notifications-key.pem'], ['cert.pem', 'notifications.pem'], ['ca.pem', 'ca.pem'],
  ]) writeFileSync(join(notificationTls, file), certificate.read(from));
  for (const [file, from] of [
    ['key.pem', 'location-key.pem'],
    ['cert.pem', 'location.pem'],
    ['ca.pem', 'ca.pem'],
  ]) {
    writeFileSync(join(locationTls, file), certificate.read(from));
  }

  const frontendPort = await freePort();
  const webOrigin = options.webOrigin ?? `https://127.0.0.1:${frontendPort}`;
  setEnvironment('CIRCLEUP_LOCAL', '1');
  setEnvironment('CIRCLEUP_LOCAL_TLS_DIR', tls);
  setEnvironment('MEMBER_WEB_ORIGIN', webOrigin);
  setEnvironment('DATABASE_URL', process.env.GROUPS_TEST_URL!);
  setEnvironment('LOCATION_DATABASE_URL', process.env.LOCATION_TEST_URL!);
  const keys = await generateKeyPair('ES256', { extractable: true });
  writeFileSync(join(tls, 'public.pem'), await exportSPKI(keys.publicKey));
  const config = { ...keys, issuer: 'a05-complete', audience: 'circleup', keyId: 'complete' };
  setEnvironment('MEMBER_JWT_PUBLIC_KEY_FILE', join(tls, 'public.pem'));
  setEnvironment('MEMBER_JWT_ISSUER', config.issuer);
  setEnvironment('MEMBER_JWT_AUDIENCE', config.audience);
  setEnvironment('MEMBER_JWT_KEY_ID', config.keyId);
  const identityPool = createIdentityPool();
  const groups = getPool();
  const locations = new pg.Pool({ connectionString: process.env.LOCATION_TEST_URL });
  const realtime = realtimePool();
  await migrateIdentity(identityPool);
  await migrateDomain(groups, 'groups');
  await migrateDomain(locations, 'location');
  await migrateRealtime(realtime);

  // Calls needs a LiveKit server, so suites without one run these providers unchanged.
  const callsEnabled = Boolean(
    process.env.CALLS_TEST_URL &&
      process.env.LIVEKIT_API_URL &&
      process.env.LIVEKIT_API_KEY &&
      process.env.LIVEKIT_API_SECRET,
  );

  const callsPool = callsEnabled
    ? new pg.Pool({ connectionString: process.env.CALLS_TEST_URL })
    : undefined;

  if (callsPool) await migrateDomain(callsPool, 'calls');
  const tokens = new AccessTokens(config);

  const registration = new RegistrationService(
    new PostgresRegistrationRepository(identityPool),
    randomBytes(32),
  );

  const sessions = new SessionService(new SessionRepository(identityPool), tokens);
  const guardians = new GuardianService(new GuardianRepository(identityPool));
  const deletions = new AccountDeletions(identityPool);
  const mailbox = new FakeOtpMailbox();
  const adminGrantsFile = join(tls, 'admin-grants.json');
  writeFileSync(adminGrantsFile, '[]');

  const eligibility = await startEligibility(
    new EligibilityService(new PostgresEligibilityAccounts(identityPool)),
    {
      host: '127.0.0.1',
      port: 0,
      allowedClientFingerprint: certificate.groupsFingerprint,
      // Groups and Notifications use separate workload identities for parent lookups.
      notificationProfileFingerprints: [certificate.notificationsFingerprint],
      guardianClientFingerprints: [
        certificate.groupsFingerprint,
        certificate.notificationsFingerprint,
      ],
      sessions,
      guardians,
      profiles: new PostgresDisplayNames(identityPool),
      erasures: deletions,
      credentials: grpc.ServerCredentials.createSsl(
        certificate.read('ca.pem'),
        [
          {
            private_key: certificate.read('server-key.pem'),
            cert_chain: certificate.read('server.pem'),
          },
        ],
        true,
      ),
    },
  );

  setEnvironment('GROUPS_IDENTITY_TARGET', 'localhost:' + eligibility.port);
  setEnvironment('GROUPS_IDENTITY_TLS_DIR', groupTls);
  setEnvironment('GROUPS_POLICY_TIME_ZONE', 'UTC');
  setEnvironment('MEMBER_IDENTITY_TARGET', 'localhost:' + eligibility.port);
  setEnvironment('MEMBER_IDENTITY_TLS_DIR', groupTls);
  setEnvironment('EXPENSES_IDENTITY_TARGET', 'localhost:' + eligibility.port);
  setEnvironment('EXPENSES_IDENTITY_TLS_DIR', groupTls);

  const identity = createService('identity', app =>
    identityRoutes(app, {
      registration,
      delivery: localOtpDelivery(mailbox, process.env, (email, id) => registration.canDeliver(email, id)),
      profile: new ProfileService(new PostgresProfileRepository(identityPool)),
      sessions,
      guardians,
      teachers: new TeacherService(identityPool),
      deletions,
      pool: identityPool,
      webOrigin,
      adminWebOrigin: options.adminWebOrigin,
      admin: new AdminService(identityPool, sessions, tokens, adminGrantsFile),
      policies: new IdentityPolicies(identityPool),
      session: (account, writer) => sessions.create(account, writer),
    }),
  );

  const groupApp = createService('groups', app =>
    groupRoutes(app, { organizations: options.organizations }),
  );
  setEnvironment('GROUPS_MEMBERSHIP_TLS_DIR', tls);
  setEnvironment(
    'GROUPS_MEMBERSHIP_CHECK_CLIENT_FINGERPRINTS',
    [certificate.groupsFingerprint, certificate.locationFingerprint, certificate.notificationsFingerprint].join(','),
  );
  setEnvironment(
    'GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS',
    [certificate.eventsFingerprint, certificate.notificationsFingerprint].join(','),
  );
  setEnvironment('GROUPS_INVITE_EMAIL_CLIENT_FINGERPRINTS', certificate.notificationsFingerprint);
  // The local Expenses client uses this fixture's Groups workload certificate.
  setEnvironment('GROUPS_SCHOOL_EXPENSE_CLIENT_FINGERPRINTS', certificate.groupsFingerprint);
  // The local Admin asks about reports with the Groups workload certificate, like the other local pairs.
  setEnvironment('GROUPS_REPORT_TARGET_CLIENT_FINGERPRINTS', certificate.groupsFingerprint);
  const membership = await startMembership(0);
  setEnvironment('ADMIN_REPORT_GROUPS_TARGET', 'localhost:' + membership.port);
  setEnvironment('ADMIN_REPORT_GROUPS_TLS_DIR', tls);
  setEnvironment('LOCATION_GROUPS_PORT', String(membership.port));
  setEnvironment('LOCATION_GROUPS_TLS_DIR', locationTls);
  setEnvironment('LOCATION_ARRIVAL_TLS_DIR', tls);
  setEnvironment(
    'LOCATION_ARRIVAL_CHECK_CURRENT_CLIENT_FINGERPRINTS',
    certificate.notificationsFingerprint,
  );
  const arrivalRpc = await startArrivalRpc(
    event => arrivalEventIsCurrent(locations, event),
    0,
  );
  const location = createService('location', locationRoutes);
  let calls: ReturnType<typeof createService> | undefined;
  let callsControl: { target: string; tlsDirectory: string } | undefined;

  if (callsEnabled) {
    setEnvironment('CALLS_DATABASE_URL', process.env.CALLS_TEST_URL!);
    setEnvironment('CALLS_GROUPS_TARGET', 'localhost:' + membership.port);
    setEnvironment('CALLS_GROUPS_TLS_DIR', groupTls);

    // Events gets its own certificate, because Calls accepts no other service here.
    const eventsTls = mkdtempSync(join(tmpdir(), 'circleup-events-'));
    writeFileSync(join(eventsTls, 'key.pem'), certificate.read('events-key.pem'));
    writeFileSync(join(eventsTls, 'cert.pem'), certificate.read('events.pem'));
    writeFileSync(join(eventsTls, 'ca.pem'), certificate.read('ca.pem'));

    const controlPort = await freePort();
    setEnvironment('CALLS_CONTROL_PORT', String(controlPort));
    setEnvironment('CALLS_CONTROL_TLS_DIR', tls);
    setEnvironment('CALLS_CONTROL_EVENTS_FINGERPRINT', certificate.eventsFingerprint);
    callsControl = { target: 'localhost:' + controlPort, tlsDirectory: eventsTls };

    calls = createService('calls', app => callRoutes(app));
  }

  const member = new MembershipClient(
    'localhost:' + membership.port,
    grpc.credentials.createSsl(
      certificate.read('ca.pem'),
      certificate.read('groups-key.pem'),
      certificate.read('groups.pem'),
    ),
  );

  const tickets = new ValkeyTickets(process.env.REALTIME_TICKETS_URL!);
  await tickets.ready();
  const replay = new ValkeyReplay(process.env.REALTIME_REPLAY_URL!);
  await replay.ready();

  const rt = createRealtime(
    {
      verifier: new PublicActorVerifier(config),
      tickets: new TicketService(tickets, revocationLookup(realtime)),
      replay,
      membership: member,
      webOrigin,
      pollMs: 40,
      ready: async () => {},
      close: async () => {},
    },
    true,
  );

  // Fastify's custom serverFactory address label defaults to HTTP even for our HTTPS server.
  // Linux containers reach the host bridge, not its loopback listener. Only expose
  // these non-production fixture listeners when gateway acceptance requires mTLS.
  const gatewayFixture =
    process.env.CU122_ACCEPTANCE === '1' ||
    process.env.CU032_ACCEPTANCE === '1' ||
    process.env.CU058_ACCEPTANCE === '1' ||
    process.env.A06_GATEWAY_TEST === '1' ||
    process.env.RELEASE_GATEWAY_TEST === '1' ||
    (process.env.NODE_ENV === 'test' && process.env.ADMIN_USERS_ACCEPTANCE === '1');

  const fixtureHost =
    gatewayFixture && process.env.CIRCLEUP_LOCAL_MTLS === '1' && process.platform !== 'win32'
      ? '0.0.0.0'
      : '127.0.0.1';

  /** Start a service on a free port and return its HTTPS address. */
  const address = async (app: typeof identity) =>
    (await app.listen({ host: fixtureHost, port: 0 }))
      .replace('http:', 'https:')
      .replace('0.0.0.0', '127.0.0.1');

  const urls = {
    identity: await address(identity),
    groups: await address(groupApp),
    location: await address(location),
    realtime: (await rt.listen({ host: fixtureHost, port: 0 }))
      .replace('http:', 'https:')
      .replace('0.0.0.0', '127.0.0.1'),
  };
  const callsUrl = calls ? await address(calls) : undefined;
  const sources = ['groups', 'location', 'identity', 'media', 'calls', 'events', 'expenses'] as const;

  const streams = sources.map(source => new EventStream(
    (source === 'media' && options.mediaValkeyUrl) || process.env.EVENTS_VALKEY_URL!,
    `${source}.events`,
    groupFeedName,
  ));

  for (const stream of streams) {
    await stream.ready();
    await stream.group();
  }

  const publishers = [
    new ProducerOutbox(groups, 'groups'),
    new ProducerOutbox(locations, 'location'),
  ];

  const callPublisher = callsPool ? new ProducerOutbox(callsPool, 'calls') : undefined;

  const feeds = streams.map(
    (stream, index) => new GroupFeed(sources[index], stream, replay, realtime, 0),
  );

  let stopped = false;
  let paused = false;
  let failure: unknown;

  const loop = (async () => {
    while (!stopped) {
      try {
        if (!paused) {
          for (let index = 0; index < publishers.length; index++)
            await publishers[index].tick(body => streams[index].publish(body));
          await publishPolicy(identityPool, streams[2]);
          await callPublisher?.tick(body => streams[4].publish(body));
          for (const feed of feeds) await feed.tick();
        }
      } catch (error) {
        failure = error;
      }

      await new Promise(resolve => setTimeout(resolve, 40));
    }
  })();

  // Standard HTTPS checks the disposable CA; browser acceptance separately trusts only its test context.
  const trustedFetch: typeof fetch = async (input, init) =>
    new Promise((resolve, reject) => {
      const requestUrl = typeof input === 'string' || input instanceof URL ? input : input.url;

      const req = request(
        requestUrl,
        {
          method: init?.method ?? 'GET',
          ca: certificate.read('ca.pem'),
          agent: false,
          ...(process.env.CIRCLEUP_LOCAL_MTLS === '1'
            ? {
                key: certificate.read('groups-key.pem'),
                cert: certificate.read('groups.pem'),
              }
            : {}),
          headers: Object.fromEntries(new Headers(init?.headers)),
          signal: init?.signal ?? undefined,
        },
        response => {
          const headers = new Headers();

          for (const [name, value] of Object.entries(response.headers)) {
            const values = Array.isArray(value) ? value : value === undefined ? [] : [value];
            for (const item of values) headers.append(name, item);
          }

          const chunks: Buffer[] = [];
          response.on('data', chunk => chunks.push(Buffer.from(chunk)));

          response.on('end', () =>
            resolve(
              new Response(
                [204, 205, 304].includes(response.statusCode ?? 0)
                  ? null
                  : new Uint8Array(Buffer.concat(chunks)),
                {
                  status: response.statusCode,
                  headers,
                },
              ),
            ),
          );
        },
      );

      req.once('error', reject);
      if (init?.body) req.write(init.body instanceof Uint8Array ? init.body : String(init.body));
      req.end();
    });

  /** Sign in a test account by reading its code from the local mailbox. */
  const nativeLogin = async (email = randomUUID() + '@example.test', profile = {}) => {
    // The demo roster owner outlives bootstrap. Its later refresh needs the
    // same local CA and client certificate even after global fetch is restored.
    const session = new MemberSession({
      origin: urls.identity,
      platform: 'mobile',
      fetch: trustedFetch,
      changed: () => {},
    });

    await session.request(email);

    await session.verify(email, mailbox.read(email).at(-1)!.code, {
      displayName: 'Member',
      dateOfBirth: '2000-01-01',
      region: 'IN',
      consentVersion: 'v1',
      ...profile,
    });

    return session;
  };

  /** Call a local service as a signed-in test account. */
  const api = async (
    session: MemberSession,
    origin: string,
    path: string,
    method = 'GET',
    body?: object,
    invite?: string,
    key = randomUUID(),
  ) => {
    const response = await trustedFetch(origin + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + (await session.access()),
        'Idempotency-Key': key,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(invite ? { 'Invite-Token': invite.split('#').at(-1)! } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    return {
      status: response.status,
      body: response.status === 204 ? undefined : await response.json(),
    };
  };
  // Exercise expiry with the fixture issuer and an otherwise valid session.
  const expiredAccess = async (session: MemberSession) => {
    const identity = await sessions.authenticate(await session.access());
    return new AccessTokens({ ...config, now: () => Date.now() - 3600000 }).issue(identity);
  };

  return {
    expiredAccess,
    urls,
    callsUrl,
    callsControl,
    arrivalRpcPort: arrivalRpc.port,
    webOrigin,
    frontendPort,
    fixtureHost,
    membershipPort: membership.port,
    memberTls: groupTls,
    notificationTls,
    tls,
    adminGrantsFile,
    identityPool,
    realtimePool: realtime,
    clientTls: {
      ca: certificate.read('ca.pem'),
      key: certificate.read('groups-key.pem'),
      cert: certificate.read('groups.pem'),
    },
    ca: certificate.read('ca.pem'),
    mailbox,
    nativeLogin,
    api,
    groups,
    locations,
    replay,
    trustedFetch,
    pause(value: boolean) {
      paused = value;
    },

    /** Stop every service, even when one of them fails to stop. */
    async close() {
      const failures: unknown[] = [];

      /** Run one cleanup step and collect its error instead of stopping. */
      const close = async (step: string, cleanup: () => unknown) => {
        if (process.env.A05_DEBUG_CLOSE === '1') console.info('Provider cleanup: ' + step);

        try {
          await cleanup();
        } catch (error) {
          failures.push(error);
        }
      };

      stopped = true;

      try {
        await close('worker loop', () => loop);
        await close('realtime', () => rt.close());
        await close('location', () => location.close());
        await close('calls', () => calls?.close());
        await close('groups', () => groupApp.close());
        await close('identity', () => identity.close());
        await close('member', () => member.close());
        await close('tickets', () => tickets.close());
        await close('replay', () => replay.close());
        for (const stream of streams) await close('stream', () => stream.close());
        await close('membership RPC', () => membership.server.forceShutdown());
        await close('arrival status RPC', () => arrivalRpc.server.forceShutdown());
        await close('eligibility RPC', () => eligibility.server.forceShutdown());
        await close('locations pool', () => locations.end());
        await close('calls pool', () => callsPool?.end());
        await close('realtime pool', () => realtime.end());
        await close('identity pool', () => identityPool.end());
        await close('groups pool', () => groups.end());
      } finally {
        for (const [name, value] of saved) {
          if (value === undefined) delete process.env[name];
          else process.env[name] = value;
        }
      }

      if (failure) failures.push(failure);
      if (failures.length) throw new AggregateError(failures, 'Provider cleanup failed');
    },
  };
}
