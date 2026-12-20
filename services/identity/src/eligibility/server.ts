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
