import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { EligibilityInputError, type EligibilityRequest, type EligibilityService } from './service.js';

/** Use the shared camelCase proto mapping expected by Groups. */
export function eligibilityDefinition(): grpc.ServiceDefinition {
  return loadSync('docs v2/internal.proto')[
    'circleup.internal.v1.EligibilityService'
  ] as grpc.ServiceDefinition;
}

export interface EligibilityListenerOptions {
  host: string;
  port: number;
  credentials: grpc.ServerCredentials;
  allowedClientFingerprint?: string;
  localTest?: boolean;
  sessions?: { active(userId: string, sessionId: string): Promise<boolean> };
  sessionClientFingerprints?: string[];
  guardians?: { isGuardian(guardianId: string, childId: string): Promise<boolean> };
}

/** Require authenticated Groups transport; plaintext is limited to explicit loopback tests. */
export async function startEligibility(service: EligibilityService, options: EligibilityListenerOptions) {
  if (options.localTest) {
    if (process.env.NODE_ENV === 'production' || options.host !== '127.0.0.1') {
      throw new Error('Insecure eligibility fixtures require non-production loopback');
    }
  } else if (!options.allowedClientFingerprint ||
    !/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/i.test(options.allowedClientFingerprint)) {
    throw new Error('Groups client certificate fingerprint required');
  }

  const server = new grpc.Server();
  if (options.sessionClientFingerprints?.some(value => !/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/i.test(value))) {
    throw new Error('Invalid session workload fingerprint');
  }
  /** Allow only the owner services that were given permission to ask about accounts. */
  function knownService(call: Pick<grpc.ServerUnaryCall<unknown, unknown>, 'getAuthContext'>): boolean {
    const auth = call.getAuthContext();
    const allowed = options.sessionClientFingerprints ?? [options.allowedClientFingerprint ?? ''];
    return Boolean(options.localTest) || (auth.transportSecurityType === 'ssl' &&
      allowed.some(value => value.toUpperCase() === auth.sslPeerCertificate?.fingerprint256));
  }

  if (options.guardians) {
    const definition = loadSync('docs v2/internal.proto')[
      'circleup.internal.v1.GuardianshipService'
    ] as grpc.ServiceDefinition;
    server.addService(definition, {
      CheckGuardian: async (
        call: grpc.ServerUnaryCall<{ guardianId: string; childId: string }, unknown>,
        done: grpc.sendUnaryData<unknown>,
      ) => {
        if (!knownService(call)) {
          done({ code: grpc.status.PERMISSION_DENIED, message: 'Service is not authorized' });
          return;
        }
        const { guardianId, childId } = call.request;
        if (![guardianId, childId].every(id => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))) {
          done({ code: grpc.status.INVALID_ARGUMENT, message: 'Invalid account identity' });
          return;
        }
        try {
          const active = await options.guardians!.isGuardian(guardianId, childId);
          if (!call.cancelled) done(null, { active });
        } catch {
          if (!call.cancelled) done({ code: grpc.status.UNAVAILABLE, message: 'Guardianship unavailable' });
        }
      },
    });
  }
  if (options.sessions) {
    const definition = loadSync('docs v2/internal.proto')[
      'circleup.internal.v1.SessionStatusService'
    ] as grpc.ServiceDefinition;
    server.addService(definition, {
      CheckSession: async (
        call: grpc.ServerUnaryCall<{ userId: string; sessionId: string }, unknown>,
        done: grpc.sendUnaryData<unknown>,
      ) => {
        if (!knownService(call)) {
          done({ code: grpc.status.PERMISSION_DENIED, message: 'Service is not authorized' });
          return;
        }
        if (!/^[0-9a-f-]{36}$/i.test(call.request.userId) || !/^[0-9a-f-]{36}$/i.test(call.request.sessionId)) {
          done({ code: grpc.status.INVALID_ARGUMENT, message: 'Invalid session identity' });
          return;
        }
        try {
          const active = await options.sessions!.active(call.request.userId, call.request.sessionId);
          if (!call.cancelled) done(null, { active });
        } catch {
          if (!call.cancelled) done({ code: grpc.status.UNAVAILABLE, message: 'Session status unavailable' });
        }
      },
    });
  }
  server.addService(eligibilityDefinition(), {
    /** Check workload identity before accessing an account, then map only safe RPC errors. */
    CheckJoinEligibility: async (
      call: grpc.ServerUnaryCall<EligibilityRequest, unknown>,
      done: grpc.sendUnaryData<unknown>,
    ) => {
      const auth = call.getAuthContext();
      const authorized = options.localTest || (
        auth.transportSecurityType === 'ssl' &&
        auth.sslPeerCertificate?.fingerprint256 === options.allowedClientFingerprint?.toUpperCase()
      );

      if (!authorized) {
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
        if (!call.cancelled) done({
          code: error instanceof EligibilityInputError ? grpc.status.INVALID_ARGUMENT : grpc.status.UNAVAILABLE,
          message: error instanceof EligibilityInputError ? 'Invalid eligibility request' : 'Eligibility unavailable',
        });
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
