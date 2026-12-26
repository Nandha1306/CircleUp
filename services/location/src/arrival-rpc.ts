import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LocationArrivalReference } from './arrival-alert.js';

type CheckRequest = {
  eventId: string;
  groupId: string;
  shareId: string;
  alertId: string;
  arrivingUserId: string;
};
type CheckResponse = { current: boolean };

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const fingerprint = /^(?:[a-f0-9]{2}:){31}[a-f0-9]{2}$/i;
const allowlistVariable = 'LOCATION_ARRIVAL_CHECK_CURRENT_CLIENT_FINGERPRINTS';

function allowedClientFingerprints() {
  const configured = process.env[allowlistVariable];
  if (!configured?.trim()) return new Set<string>();

  const values = configured.split(',').map(value => value.trim());
  if (values.some(value => !fingerprint.test(value))) {
    throw new Error(`Invalid ${allowlistVariable} configuration`);
  }

  return new Set(values.map(value => value.replaceAll(':', '').toUpperCase()));
}

function peerFingerprint(call: grpc.ServerUnaryCall<unknown, unknown>) {
  try {
    const raw = call.getAuthContext().sslPeerCertificate?.raw;
    return raw
      ? new X509Certificate(raw).fingerprint256.replaceAll(':', '').toUpperCase()
      : null;
  } catch {
    return null;
  }
}

function validRequest(request: CheckRequest) {
  return (
    typeof request.eventId === 'string' &&
    uuid.test(request.eventId) &&
    typeof request.groupId === 'string' &&
    uuid.test(request.groupId) &&
    typeof request.shareId === 'string' &&
    uuid.test(request.shareId) &&
    typeof request.alertId === 'string' &&
    uuid.test(request.alertId) &&
    typeof request.arrivingUserId === 'string' &&
    uuid.test(request.arrivingUserId)
  );
}

/** Start the private Location validity RPC with a mandatory mTLS workload allowlist. */
export async function startArrivalRpc(
  isCurrent: (event: LocationArrivalReference) => Promise<boolean>,
  port = Number(process.env.LOCATION_ARRIVAL_PORT || 9105),
) {
  const allowed = allowedClientFingerprints();
  const tlsDirectory = process.env.LOCATION_ARRIVAL_TLS_DIR ?? '/run/tls';
  const credentials = grpc.ServerCredentials.createSsl(
    readFileSync(join(tlsDirectory, 'ca.pem')),
    [
      {
        private_key: readFileSync(join(tlsDirectory, 'key.pem')),
        cert_chain: readFileSync(join(tlsDirectory, 'cert.pem')),
      },
    ],
    true,
  );
  const service = loadSync('docs v2/internal.proto')[
    'circleup.internal.v1.LocationArrivalService'
  ] as grpc.ServiceDefinition;
  const server = new grpc.Server();

  server.addService(service, {
    CheckArrivalEventCurrent: async (
      call: grpc.ServerUnaryCall<CheckRequest, CheckResponse>,
      done: grpc.sendUnaryData<CheckResponse>,
    ) => {
      const client = peerFingerprint(call);
      if (!client) {
        return done({
          code: grpc.status.UNAUTHENTICATED,
          message: 'Client certificate required',
        });
      }
      if (!allowed.has(client)) {
        return done({
          code: grpc.status.PERMISSION_DENIED,
          message: 'Workload is not authorized',
        });
      }
      if (!validRequest(call.request)) {
        return done({
          code: grpc.status.INVALID_ARGUMENT,
          message: 'Invalid arrival event identifiers',
        });
      }

      const reference: LocationArrivalReference = {
        id: call.request.eventId,
        data: {
          groupId: call.request.groupId,
          shareId: call.request.shareId,
          alertId: call.request.alertId,
          arrivedUserId: call.request.arrivingUserId,
        },
      };

      try {
        done(null, { current: await isCurrent(reference) });
      } catch {
        done({
          code: grpc.status.UNAVAILABLE,
          message: 'Arrival status unavailable',
        });
      }
    },
  });

  const local = process.env.CIRCLEUP_LOCAL === '1' && process.env.NODE_ENV !== 'production';
  const boundPort = await new Promise<number>((resolve, reject) =>
    server.bindAsync(
      (local ? '127.0.0.1' : '0.0.0.0') + ':' + port,
      credentials,
      (error, address) => (error ? reject(error) : resolve(address)),
    ),
  );

  return { server, port: boundPort };
}
