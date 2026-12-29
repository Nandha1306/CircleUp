import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import {
  EligibilityInputError,
  type EligibilityRequest,
  type EligibilityService,
} from './service.js';
import { isErasureService } from '../deletions.js';

/** Use the shared camelCase proto mapping expected by Groups. */
export function eligibilityDefinition(): grpc.ServiceDefinition {
  return loadSync('docs v2/internal.proto')[
    'circleup.internal.v1.EligibilityService'
  ] as grpc.ServiceDefinition;
}

/** Network, certificate and provider settings for Identity's private gRPC server. */
export interface EligibilityListenerOptions {
  host: string;
  port: number;
  credentials: grpc.ServerCredentials;
  allowedClientFingerprint?: string;
  localTest?: boolean;
  sessions?: { active(userId: string, sessionId: string): Promise<boolean> };
  sessionClientFingerprints?: string[];
  guardianClientFingerprints?: string[];
  notificationProfileFingerprints?: string[];
  guardians?: {
    isGuardian(guardianId: string, childId: string): Promise<boolean>;
    children(guardianId: string): Promise<{ id: string; displayName: string }[]>;
    parents?(childId: string): Promise<{ id: string; displayName: string }[]>;
  };
  profiles?: {
    displayNames(userIds: string[]): Promise<{ id: string; displayName: string }[]>;
    isTeacher?(userId: string): Promise<boolean>;
    accountStatus?(
      userId: string,
    ): Promise<{ active: boolean; adult: boolean; teacher: boolean }>;
    findAccountByEmail?(email: string): Promise<string | undefined>;
  };
  erasures?: {
    due(service: string): Promise<{ userId: string; email: string }[]>;
    confirm(service: string, userId: string): Promise<void>;
  };
}

/** Require authenticated Groups transport; plaintext is limited to explicit loopback tests. */
export async function startEligibility(
  service: EligibilityService,
  options: EligibilityListenerOptions,
) {
  if (options.localTest) {
    if (process.env.NODE_ENV === 'production' || options.host !== '127.0.0.1') {
      throw new Error('Insecure eligibility fixtures require non-production loopback');
    }
  } else if (
    !options.allowedClientFingerprint ||
    !/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/i.test(options.allowedClientFingerprint)
  ) {
    throw new Error('Groups client certificate fingerprint required');
  }

  const server = new grpc.Server();

  if (
    options.sessionClientFingerprints?.some(
      value => !/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/i.test(value),
    )
  ) {
    throw new Error('Invalid session workload fingerprint');
  }
  if (
    options.guardianClientFingerprints?.some(
      value => !/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/i.test(value),
    )
  ) {
    throw new Error('Invalid guardian workload fingerprint');
  }
  if (
    options.notificationProfileFingerprints?.some(
      value => !/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/i.test(value),
    )
  ) {
    throw new Error('Invalid notification profile fingerprint');
  }

  /** Allow only the owner services that were given permission to ask about accounts. */
  function knownService(
    call: Pick<grpc.ServerUnaryCall<unknown, unknown>, 'getAuthContext'>,
  ): boolean {
    const auth = call.getAuthContext();
    const allowed = options.sessionClientFingerprints ?? [options.allowedClientFingerprint ?? ''];

    return Boolean(options.localTest) ||
      (auth.transportSecurityType === 'ssl' &&
        allowed.some(value => value.toUpperCase() === auth.sslPeerCertificate?.fingerprint256));
  }

  /** Check the caller and the ids, then answer or report that the lookup is unavailable. */
  function guarded<T>(
    valid: (request: T) => boolean,
    answer: (request: T) => Promise<object>,
    unavailable: string,
    authorized = knownService,
  ) {
    return async (call: grpc.ServerUnaryCall<T, unknown>, done: grpc.sendUnaryData<unknown>) => {
      if (!authorized(call)) {
        done({ code: grpc.status.PERMISSION_DENIED, message: 'Service is not authorized' });
        return;
      }

      if (!valid(call.request)) {
        done({ code: grpc.status.INVALID_ARGUMENT, message: 'Invalid account identity' });
        return;
      }

      try {
        const reply = await answer(call.request);

        if (!call.cancelled) done(null, reply);
      } catch {
        if (!call.cancelled) done({ code: grpc.status.UNAVAILABLE, message: unavailable });
      }
    };
  }

  /** Additional Expenses credentials grant access only to the guardian service. */
  function guardianAuthorized(
    call: Pick<grpc.ServerUnaryCall<unknown, unknown>, 'getAuthContext'>,
  ) {
    if (knownService(call)) return true;
    const auth = call.getAuthContext();
    return auth.transportSecurityType === 'ssl' &&
      (options.guardianClientFingerprints ?? []).some(
        value => value.toUpperCase() === auth.sslPeerCertificate?.fingerprint256,
      );
  }

  /** The account-match RPC is restricted to the Notifications workload alone. */
  function notificationProfileAuthorized(
    call: Pick<grpc.ServerUnaryCall<unknown, unknown>, 'getAuthContext'>,
  ) {
    if (options.localTest) return true;
    const auth = call.getAuthContext();

    return auth.transportSecurityType === 'ssl' &&
      (options.notificationProfileFingerprints ?? []).some(
        value => value.toUpperCase() === auth.sslPeerCertificate?.fingerprint256,
      );
  }

  /** Age and region answers go to the Groups certificate alone. */
  function groupsOnly(call: Pick<grpc.ServerUnaryCall<unknown, unknown>, 'getAuthContext'>) {
    const auth = call.getAuthContext();

    return (
      Boolean(options.localTest) ||
      (auth.transportSecurityType === 'ssl' &&
        auth.sslPeerCertificate?.fingerprint256 === options.allowedClientFingerprint?.toUpperCase())
    );
  }

  /** Accept only UUID text, so nothing else reaches a database query. */
  const isId = (id: string) => id.length === 36 && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

  if (options.guardians) {
    const definition = loadSync('docs v2/internal.proto')[
      'circleup.internal.v1.GuardianshipService'
    ] as grpc.ServiceDefinition;

    const guardians = options.guardians;

    server.addService(definition, {
      // Is this adult an approved parent of this teen?
      CheckGuardian: guarded<{ guardianId: string; childId: string }>(
        request => isId(request.guardianId) && isId(request.childId),
        async request => ({
          active: await guardians.isGuardian(request.guardianId, request.childId),
        }),
        'Guardianship unavailable',
        guardianAuthorized,
      ),

      // Teens this adult currently supervises.
      ListChildren: guarded<{ guardianId: string }>(
        request => isId(request.guardianId),
        async request => ({ children: await guardians.children(request.guardianId) }),
        'Guardianship unavailable',
      ),
      ListParents: guarded<{ childId: string }>(
        request => isId(request.childId),
        async request => {
          if (!guardians.parents) throw new Error('Parent lookup unavailable');
          return { parents: await guardians.parents(request.childId) };
        },
        'Guardianship unavailable',
        guardianAuthorized,
      ),
    });
  }

  if (options.profiles) {
    const definition = loadSync('docs v2/internal.proto')[
      'circleup.internal.v1.ProfileService'
    ] as grpc.ServiceDefinition;

    const profiles = options.profiles;

    server.addService(definition, {
      // An empty repeated field arrives as undefined.
      ListDisplayNames: guarded<{ userIds?: string[] }>(
        ({ userIds = [] }) => userIds.length > 0 && userIds.length <= 200 && userIds.every(isId),
        async ({ userIds = [] }) => ({
          // Copy the two public fields, so a wider query result can never be sent.
          accounts: (await profiles.displayNames(userIds)).map(({ id, displayName }) => ({
            id,
            displayName,
          })),
        }),
        'Display names unavailable',
      ),

      // Is this account currently marked as a teacher?
      CheckTeacher: guarded<{ userId: string }>(
        request => isId(request.userId),
        async request => {
          if (!profiles.isTeacher) throw new Error('Teacher lookup unavailable');

          return { teacher: await profiles.isTeacher(request.userId) };
        },
        'Teacher status unavailable',
      ),

      // May this account still act and receive notifications?
      CheckAccountStatus: guarded<{ userId: string }>(
        request => isId(request.userId),
        async request => {
          if (!profiles.accountStatus) throw new Error('Account status unavailable');

          return profiles.accountStatus(request.userId);
        },
        'Account status unavailable',
      ),

      FindAccountByEmail: guarded<{ email: string }>(
        request =>
          typeof request.email === 'string' &&
          request.email.length <= 320 &&
          /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(request.email),
        async request => {
          if (!profiles.findAccountByEmail) throw new Error('Account lookup unavailable');
          const userId = await profiles.findAccountByEmail(request.email.trim());

          return userId ? { userId } : {};
        },
        'Account lookup unavailable',
        notificationProfileAuthorized,
      ),
    });
  }

  if (options.erasures) {
    const definition = loadSync('docs v2/internal.proto')[
      'circleup.internal.v1.AccountErasureService'
    ] as grpc.ServiceDefinition;

    const erasures = options.erasures;

    server.addService(definition, {
      // Return accounts due for erasure in this service; email is sent only to groups.
      ListErasures: guarded<{ service: string }>(
        request => isErasureService(request.service),
        async request => ({
          erasures: (await erasures.due(request.service)).map(({ userId, email }) => ({
            userId,
            email: request.service === 'groups' ? email : '',
          })),
        }),
        'Account erasures unavailable',
      ),

      // Record that this service finished erasing one account.
      ConfirmErasure: guarded<{ service: string; userId: string }>(
        request => isErasureService(request.service) && isId(request.userId),
        async request => {
          await erasures.confirm(request.service, request.userId.toLowerCase());

          return {};
        },
        'Account erasure confirmation unavailable',
      ),
    });
  }

  if (options.sessions) {
    const definition = loadSync('docs v2/internal.proto')[
      'circleup.internal.v1.SessionStatusService'
    ] as grpc.ServiceDefinition;

    server.addService(definition, {
      // Lets other services reject a token whose login was revoked.
      CheckSession: async (
        call: grpc.ServerUnaryCall<{ userId: string; sessionId: string }, unknown>,
        done: grpc.sendUnaryData<unknown>,
      ) => {
        if (!knownService(call)) {
          done({ code: grpc.status.PERMISSION_DENIED, message: 'Service is not authorized' });
          return;
        }

        if (
          !/^[0-9a-f-]{36}$/i.test(call.request.userId) ||
          !/^[0-9a-f-]{36}$/i.test(call.request.sessionId)
        ) {
          done({ code: grpc.status.INVALID_ARGUMENT, message: 'Invalid session identity' });
          return;
        }

        try {
          const active = await options.sessions!.active(
            call.request.userId,
            call.request.sessionId,
          );

          if (!call.cancelled) done(null, { active });
        } catch {
          if (!call.cancelled) {
            done({ code: grpc.status.UNAVAILABLE, message: 'Session status unavailable' });
          }
        }
      },
    });
  }

  server.addService(eligibilityDefinition(), {
    /** Only Groups may ask; an unknown account answers like an outage, never with a guess. */
    GetAccountRegion: async (
      call: grpc.ServerUnaryCall<{ userId: string }, unknown>,
      done: grpc.sendUnaryData<unknown>,
    ) => {
      if (!groupsOnly(call)) {
        done({ code: grpc.status.PERMISSION_DENIED, message: 'Service is not authorized' });
        return;
      }

      if (!isId(call.request.userId)) {
        done({ code: grpc.status.INVALID_ARGUMENT, message: 'Invalid account identity' });
        return;
      }

      try {
        const region = await service.region(call.request.userId);
        if (!region) done({ code: grpc.status.NOT_FOUND, message: 'Unknown account' });
        else done(null, { region });
      } catch {
        done({ code: grpc.status.UNAVAILABLE, message: 'Region unavailable' });
      }
    },

    /** Check workload identity before accessing an account, then map only safe RPC errors. */
    CheckJoinEligibility: async (
      call: grpc.ServerUnaryCall<EligibilityRequest, unknown>,
      done: grpc.sendUnaryData<unknown>,
    ) => {
      if (!groupsOnly(call)) {
        done({ code: grpc.status.PERMISSION_DENIED, message: 'Service is not authorized' });
        return;
      }

      if (call.cancelled || Number(call.getDeadline()) <= Date.now()) {
        done({ code: grpc.status.DEADLINE_EXCEEDED, message: 'Eligibility deadline exceeded' });
        return;
      }

      try {
        const decision = await service.check(call.request);

        if (!call.cancelled) done(null, decision);
      } catch (error) {
        if (!call.cancelled) {
          done({
            code:
              error instanceof EligibilityInputError
                ? grpc.status.INVALID_ARGUMENT
                : grpc.status.UNAVAILABLE,
            message:
              error instanceof EligibilityInputError
                ? 'Invalid eligibility request'
                : 'Eligibility unavailable',
          });
        }
      }
    },
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.bindAsync(`${options.host}:${options.port}`, options.credentials, (error, bound) => {
      if (error) reject(error);
      else resolve(bound);
    });
  });

  return { server, port };
}
