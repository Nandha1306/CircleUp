import type { FastifyInstance } from 'fastify';
import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { memberMode } from '../../../packages/member-auth/requests.js';

/** The age rule Identity is asked to check. */
export type Policy = { revision: string; min_age: number; max_age: number };
export type Candidate = { id: string; age?: number };
type Eligibility = { eligible?: boolean; policyVersion?: string; parentApprovalRequired?: boolean };

/** Whether the person may join, and whether a parent must approve first. */
export type JoinDecision = { eligible: boolean; needsParent: boolean };

/** A member's id and public name. */
export type Account = { id: string; displayName: string };
export type Child = Account;

// The server already verified the invite recipient. Only Identity needs the date of birth.
/** Load the gRPC contract for Identity's age check. */
export function eligibilityService() {
  return loadSync('docs v2/internal.proto')[
    'circleup.internal.v1.EligibilityService'
  ] as grpc.ServiceDefinition;
}

/** Error used when Identity cannot answer, so the join is refused. */
function unavailable() {
  return Object.assign(new Error('Join eligibility unavailable'), {
    statusCode: 503,
  });
}

/** Build the call that asks Identity whether a user's age fits the group policy. */
export function identityChecker(
  app: FastifyInstance,
  target: string,
  credentials: grpc.ChannelCredentials,
  timeZone: string,
) {
  new Intl.DateTimeFormat('en', { timeZone }); // Validate configuration before accepting requests.
  const Client = grpc.makeGenericClientConstructor(eligibilityService(), 'EligibilityService');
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
    return new Promise<JoinDecision>((resolve, reject) => {
      client.CheckJoinEligibility(
        request,
        { deadline: Date.now() + 1200 },
        (error: grpc.ServiceError | null, result?: Eligibility) => {
          // A missing parent answer comes from an older Identity; refuse instead of skipping the parent.
          if (
            error ||
            !result ||
            result.policyVersion !== version ||
            result.parentApprovalRequired === undefined
          ) {
            return reject(unavailable());
          }

          resolve({
            eligible: result.eligible === true,
            needsParent: result.parentApprovalRequired,
          });
        },
      );
    });
  };
}

/** Ask Identity where an account is registered. No answer refuses the action; nothing is guessed. */
export function identityRegion(
  app: FastifyInstance,
  target: string,
  credentials: grpc.ChannelCredentials,
) {
  const Client = grpc.makeGenericClientConstructor(eligibilityService(), 'EligibilityService');
  const client = new Client(target, credentials);

  app.addHook('onClose', async () => client.close());

  return (userId: string) =>
    new Promise<string>((resolve, reject) => {
      client.GetAccountRegion(
        { userId },
        { deadline: Date.now() + 1200 },
        (error: grpc.ServiceError | null, result?: { region?: string }) => {
          if (error || !/^[A-Z]{2}$/.test(result?.region ?? '')) reject(unavailable());
          else resolve(result!.region!);
        },
      );
    });
}

/** Ask Identity which teens this adult supervises right now. */
export function identityChildren(
  app: FastifyInstance,
  target: string,
  credentials: grpc.ChannelCredentials,
) {
  const Client = grpc.makeGenericClientConstructor(
    loadSync('docs v2/internal.proto')[
      'circleup.internal.v1.GuardianshipService'
    ] as grpc.ServiceDefinition,
    'GuardianshipService',
  );

  const client = new Client(target, credentials);

  app.addHook('onClose', async () => client.close());

  return (guardianId: string) =>
    new Promise<Child[]>((resolve, reject) => {
      client.ListChildren(
        { guardianId },
        { deadline: Date.now() + 1200 },
        (error: grpc.ServiceError | null, result?: { children?: Child[] }) => {
          if (error || !result) reject(unavailable());
          else resolve(result.children ?? []);
        },
      );
    });
}

/** Open one shared ProfileService gRPC client and close it when Fastify shuts down. */
function profileClient(
  app: FastifyInstance,
  target: string,
  credentials: grpc.ChannelCredentials,
) {
  const Client = grpc.makeGenericClientConstructor(
    loadSync('docs v2/internal.proto')[
      'circleup.internal.v1.ProfileService'
    ] as grpc.ServiceDefinition,
    'ProfileService',
  );

  const client = new Client(target, credentials);

  app.addHook('onClose', async () => client.close());

  return client;
}

/** Ask Identity for the display names of circle members, at most 200 per request. */
export function identityNames(
  app: FastifyInstance,
  target: string,
  credentials: grpc.ChannelCredentials,
  client = profileClient(app, target, credentials),
) {
  /** Send one bounded batch of ids. */
  const batch = (userIds: string[]) =>
    new Promise<Account[]>((resolve, reject) => {
      client.ListDisplayNames(
        { userIds },
        { deadline: Date.now() + 1200 },
        (error: grpc.ServiceError | null, result?: { accounts?: Account[] }) => {
          if (error || !result) reject(unavailable());
          else resolve(result.accounts ?? []);
        },
      );
    });

  return async (userIds: string[]): Promise<Account[]> => {
    const requests: Promise<Account[]>[] = [];

    for (let start = 0; start < userIds.length; start += 200)
      requests.push(batch(userIds.slice(start, start + 200)));

    return (await Promise.all(requests)).flat();
  };
}

/** Ask Identity whether this account is marked as a teacher right now. */
export function identityTeacher(
  app: FastifyInstance,
  target: string,
  credentials: grpc.ChannelCredentials,
  client = profileClient(app, target, credentials),
) {
  return (userId: string) =>
    new Promise<boolean>((resolve, reject) => {
      client.CheckTeacher(
        { userId },
        { deadline: Date.now() + 1200 },
        (error: grpc.ServiceError | null, result?: { teacher?: boolean }) => {
          // A missing teacher answer comes from an older Identity; refuse instead of assuming false.
          if (error || !result || result.teacher === undefined) reject(unavailable());
          else resolve(result.teacher);
        },
      );
    });
}

/** Connect the age, parent, name and teacher lookups to Identity, or to fixtures in the local demo. */
export function identityClients(app: FastifyInstance) {
  const target = process.env.GROUPS_IDENTITY_TARGET;

  if (
    target === undefined &&
    !memberMode() &&
    process.env.CIRCLEUP_LOCAL === '1' &&
    process.env.NODE_ENV !== 'production'
  ) {
    // Demo user 3 is the parent of demo user 4, who is 17; demo user 1 is a teacher.
    const teen = { id: '44444444-4444-4444-8444-444444444444', displayName: 'User 4' };

    return {
      eligible: async (user: Candidate, p: Policy): Promise<JoinDecision> => {
        // Approving a join request has only the id, so demo adults count as 25.
        const age = user.age ?? (user.id === teen.id ? 17 : /^[1-3]/.test(user.id) ? 25 : undefined);

        return {
          eligible: age !== undefined && age >= p.min_age && age <= p.max_age,
          needsParent: age !== undefined && age < 18,
        };
      },
      children: async (guardianId: string): Promise<Child[]> =>
        guardianId.startsWith('3') ? [teen] : [],
      names: async (userIds: string[]): Promise<Account[]> =>
        userIds.map(id => ({ id, displayName: 'User ' + id[0] })),
      teacher: async (userId: string): Promise<boolean> => userId.startsWith('1'),
      region: async (): Promise<string> => 'IN',
    };
  }

  // The incoming gateway certificate is server-only. Use a separate client identity.
  const dir = process.env.GROUPS_IDENTITY_TLS_DIR;
  const zone = process.env.GROUPS_POLICY_TIME_ZONE;

  if (!target?.trim() || !dir || !zone) {
    throw new Error('Identity requires target, client TLS directory and policy time zone');
  }

  const read = (name: string) => readFileSync(join(dir, name + '.pem'));
  const credentials = grpc.credentials.createSsl(read('ca'), read('key'), read('cert'));
  const profiles = profileClient(app, target, credentials);

  return {
    eligible: identityChecker(app, target, credentials, zone),
    children: identityChildren(app, target, credentials),
    names: identityNames(app, target, credentials, profiles),
    teacher: identityTeacher(app, target, credentials, profiles),
    region: identityRegion(app, target, credentials),
  };
}
