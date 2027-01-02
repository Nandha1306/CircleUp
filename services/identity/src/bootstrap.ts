import { readFileSync } from 'node:fs';
import { BlockList, isIP } from 'node:net';
import { join } from 'node:path';
import * as grpc from '@grpc/grpc-js';
import type { Pool } from 'pg';
import type { IdentityDependencies } from './routes.js';
import { RegistrationService } from './registration/service.js';
import { PostgresRegistrationRepository } from './registration/repository.js';
import { configuredTokens } from './sessions/configuration.js';
import { SessionService } from './sessions/service.js';
import { SessionRepository } from './sessions/repository.js';
import { FakeOtpMailbox } from './otp-delivery.js';
import { resolveOtpDelivery } from './brevo-otp.js';
import { EligibilityService } from './eligibility/service.js';
import { PostgresEligibilityAccounts } from './eligibility/repository.js';
import { startEligibility } from './eligibility/server.js';
import { AdminService } from './admin.js';
import { ProfileService } from './profile.js';
import { PostgresDisplayNames, PostgresProfileRepository } from './profile-repository.js';
import { IdentityPolicies } from './policies.js';
import { GuardianRepository } from './guardians/repository.js';
import { GuardianService } from './guardians/service.js';
import { TeacherService } from './teachers.js';
import { AccountDeletions } from './deletions.js';

// Only a specific private interface may receive non-local workload RPCs.
const privateAddresses = new BlockList();
privateAddresses.addSubnet('10.0.0.0', 8);
privateAddresses.addSubnet('172.16.0.0', 12);
privateAddresses.addSubnet('192.168.0.0', 16);
privateAddresses.addSubnet('fc00::', 7, 'ipv6');

export function identityGrpcHost(env: NodeJS.ProcessEnv): string {
  if (env.IDENTITY_DEMO_MODE === '1' && env.CIRCLEUP_LOCAL === '1' && env.NODE_ENV !== 'production') {
    return '127.0.0.1';
  }
  const host = env.IDENTITY_GRPC_BIND_ADDRESS?.trim() ?? '';
  const family = isIP(host);
  if (family === 4 && privateAddresses.check(host)) return host;
  if (family === 6 && !host.includes('%') && /^f[cd]/i.test(host) && privateAddresses.check(host, 'ipv6')) {
    return `[${host}]`;
  }
  throw new Error('IDENTITY_GRPC_BIND_ADDRESS requires an explicit private interface address');
}

/** Validate delivery and transport before opening the private listener. */
export async function startIdentity(pool: Pool) {
  const secret = process.env.IDENTITY_OTP_SECRET;
  const webOrigin = process.env.IDENTITY_WEB_ORIGIN;
  const adminWebOrigin = process.env.IDENTITY_ADMIN_WEB_ORIGIN;
  const tlsDirectory = process.env.IDENTITY_GRPC_TLS_DIR;
  const fingerprint = process.env.IDENTITY_GROUPS_CERT_FINGERPRINT;

  if (!secret || !/^[0-9a-f]{64}$/i.test(secret)) {
    throw new Error('Identity OTP secret configuration is invalid');
  }

  if (!webOrigin || new URL(webOrigin).origin !== webOrigin || !webOrigin.startsWith('https://')) {
    throw new Error('Identity requires an exact HTTPS web origin');
  }

  if (
    adminWebOrigin &&
    (new URL(adminWebOrigin).origin !== adminWebOrigin || !adminWebOrigin.startsWith('https://'))
  ) {
    throw new Error('Identity requires an exact HTTPS admin origin');
  }

  if (!tlsDirectory || !fingerprint) {
    throw new Error('Identity eligibility TLS configuration is incomplete');
  }

  const registration = new RegistrationService(
    new PostgresRegistrationRepository(pool),
    Buffer.from(secret, 'hex'),
  );

  const delivery = resolveOtpDelivery(
    process.env,
    () => new FakeOtpMailbox(),
    (email, id) => registration.canDeliver(email, id),
  );
  const host = identityGrpcHost(process.env);
  const tokens = await configuredTokens();
  const sessions = new SessionService(new SessionRepository(pool), tokens);
  const guardians = new GuardianService(new GuardianRepository(pool));
  const deletions = new AccountDeletions(pool);

  await registration.ready();
  await sessions.ready();

  // mTLS authenticates the certificate; the fingerprint authorizes the Groups workload specifically.
  const pem = (name: string) => readFileSync(join(tlsDirectory, `${name}.pem`));

  const listener = await startEligibility(
    new EligibilityService(new PostgresEligibilityAccounts(pool)),
    {
      host,
      port: 9101,
      credentials: grpc.ServerCredentials.createSsl(
        pem('ca'),
        [
          {
            private_key: pem('key'),
            cert_chain: pem('cert'),
          },
        ],
        true,
      ),
      allowedClientFingerprint: fingerprint,
      sessions,
      guardians,
      profiles: new PostgresDisplayNames(pool),
      erasures: deletions,
      sessionClientFingerprints: process.env.IDENTITY_SESSION_CLIENT_FINGERPRINTS?.split(',').map(
        value => value.trim(),
      ),
      guardianClientFingerprints: process.env.IDENTITY_GUARDIAN_CLIENT_FINGERPRINTS
        ?.split(',')
        .map(value => value.trim())
        .filter(Boolean),
      notificationProfileFingerprints: process.env.IDENTITY_NOTIFICATION_PROFILE_CLIENT_FINGERPRINTS
        ?.split(',')
        .map(value => value.trim())
        .filter(Boolean),
    },
  );

  const dependencies: IdentityDependencies = {
    policies: new IdentityPolicies(pool),
    profile: new ProfileService(new PostgresProfileRepository(pool)),
    registration,
    sessions,
    guardians,
    teachers: new TeacherService(pool),
    deletions,
    pool,
    webOrigin,
    adminWebOrigin,
    delivery,
    session: (account, transaction) => sessions.create(account, transaction),
    ...(process.env.IDENTITY_ADMIN_GRANTS_FILE
      ? {
          admin: new AdminService(pool, sessions, tokens, process.env.IDENTITY_ADMIN_GRANTS_FILE),
        }
      : {}),
  };

  return { dependencies, listener };
}
