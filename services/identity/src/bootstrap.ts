import { readFileSync } from 'node:fs';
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

/** Compose the guarded local providers; production email delivery remains a separate integration. */
export async function localIdentity(pool: Pool) {
  if (process.env.CIRCLEUP_LOCAL !== '1' || process.env.NODE_ENV === 'production') {
    throw new Error('Local Identity providers require non-production local mode');
  }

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

  const tokens = await configuredTokens();
  const sessions = new SessionService(new SessionRepository(pool), tokens);
  const guardians = new GuardianService(new GuardianRepository(pool));
  const deletions = new AccountDeletions(pool);

  await registration.ready();
  await sessions.ready();
  // Construct guarded delivery before binding RPC so a fixture guard cannot leak a listener.
  const delivery = new FakeOtpMailbox();

  // mTLS authenticates the certificate; the fingerprint authorizes the Groups workload specifically.
  const pem = (name: string) => readFileSync(join(tlsDirectory, `${name}.pem`));

  const listener = await startEligibility(
    new EligibilityService(new PostgresEligibilityAccounts(pool)),
    {
      host: '127.0.0.1',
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
