import type { FastifyInstance } from 'fastify';
import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { memberMode } from '../../../packages/member-auth/requests.js';

type Policy = { revision: string; min_age: number; max_age: number };
type Candidate = { id: string; age?: number };
type Eligibility = { eligible?: boolean; policyVersion?: string };

// The server already verified the invite recipient. Only Identity needs the date of birth.
export function eligibilityService() {
  return loadSync('docs v2/internal.proto')[
    'circleup.internal.v1.EligibilityService'
  ] as grpc.ServiceDefinition;
}
function unavailable() {
  return Object.assign(new Error('Join eligibility unavailable'), {
    statusCode: 503,
  });
}

export function identityChecker(
  app: FastifyInstance,
  target: string,
  credentials: grpc.ChannelCredentials,
  timeZone: string,
) {
  new Intl.DateTimeFormat('en', { timeZone }); // Validate configuration before accepting requests.
  const Client = grpc.makeGenericClientConstructor(
    eligibilityService(),
    'EligibilityService',
  );
  const client = new Client(target, credentials);
  app.addHook('onClose', async () => client.close());
  return async (user: Candidate, policy: Policy) => {
    const version = 'v' + policy.revision;
    const request = {
      userId: user.id,
      minimumAge: policy.min_age,
      maximumAge: policy.max_age,
      policyVersion: version,
      scopeTimeZone: timeZone,
    };
    // Bound the wait while the transaction holds the final-seat lock.
    return new Promise<boolean>((resolve, reject) => {
      client.CheckJoinEligibility(
        request,
        { deadline: Date.now() + 1200 },
        (error: grpc.ServiceError | null, result?: Eligibility) => {
          if (error || !result || result.policyVersion !== version)
            return reject(unavailable());
          resolve(result.eligible === true);
        },
      );
    });
  };
}

export function joinChecker(app: FastifyInstance) {
  const target = process.env.GROUPS_IDENTITY_TARGET;
  if (
    target === undefined &&
    !memberMode() &&
    process.env.CIRCLEUP_LOCAL === '1' &&
    process.env.NODE_ENV !== 'production'
  ) {
    return async (user: Candidate, p: Policy) =>
      user.age !== undefined && user.age >= p.min_age && user.age <= p.max_age;
  }
  // The incoming gateway certificate is server-only. Use a separate client identity.
  const dir = process.env.GROUPS_IDENTITY_TLS_DIR;
  const zone = process.env.GROUPS_POLICY_TIME_ZONE;
  if (!target?.trim() || !dir || !zone)
    throw new Error(
      'Identity requires target, client TLS directory and policy time zone',
    );
  const read = (name: string) => readFileSync(join(dir, name + '.pem'));
  return identityChecker(
    app,
    target,
    grpc.credentials.createSsl(read('ca'), read('key'), read('cert')),
    zone,
  );
}
