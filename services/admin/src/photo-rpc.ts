import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type PreviewRequest = { photoId: string; adminId: string };
type PreviewResponse = { allowed: boolean };

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const fingerprint = /^(?:[a-f0-9]{2}:){31}[a-f0-9]{2}$/i;
const allowlistVariable = 'ADMIN_PHOTO_PREVIEW_CLIENT_FINGERPRINTS';

/** Read which service certificates may call; an empty list refuses everyone. */
function allowedClients(): Set<string> {
  const values = (process.env[allowlistVariable] ?? '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);

  if (values.some(value => !fingerprint.test(value))) {
    throw new Error(`Invalid ${allowlistVariable} configuration`);
  }

  return new Set(values.map(value => value.toUpperCase()));
}

/** The caller's certificate fingerprint, if it sent a certificate. */
function clientFingerprint(call: grpc.ServerUnaryCall<unknown, unknown>): string | undefined {
  const raw = call.getAuthContext().sslPeerCertificate?.raw;

  return raw && new X509Certificate(raw).fingerprint256;
}

/** Start the private RPC that Media asks before it shows a reported photo. */
export async function startPhotoRpc(
  record: (adminId: string, photoId: string) => Promise<boolean>,
  port = Number(process.env.ADMIN_PHOTO_PREVIEW_PORT || 9111),
) {
  const allowed = allowedClients();
  const tlsDirectory = process.env.ADMIN_PHOTO_PREVIEW_TLS_DIR ?? '/run/tls';
  const read = (name: string) => readFileSync(join(tlsDirectory, name));

  // `true` refuses callers without a certificate from our CA.
  const credentials = grpc.ServerCredentials.createSsl(
    read('ca.pem'),
    [{ private_key: read('key.pem'), cert_chain: read('cert.pem') }],
    true,
  );
  const service = loadSync('docs v2/internal.proto')[
    'circleup.internal.v1.PhotoReportService'
  ] as grpc.ServiceDefinition;
  const server = new grpc.Server();

  server.addService(service, {
    RecordPhotoPreview: async (
      call: grpc.ServerUnaryCall<PreviewRequest, PreviewResponse>,
      done: grpc.sendUnaryData<PreviewResponse>,
    ) => {
      try {
        if (!allowed.has(clientFingerprint(call) ?? '')) {
          return done({ code: grpc.status.PERMISSION_DENIED, message: 'Workload is not authorized' });
        }

        const { adminId, photoId } = call.request;

        if (!uuid.test(adminId) || !uuid.test(photoId)) {
          return done({ code: grpc.status.INVALID_ARGUMENT, message: 'Invalid preview identifiers' });
        }

        done(null, { allowed: await record(adminId, photoId) });
      } catch {
        done({ code: grpc.status.UNAVAILABLE, message: 'Report status unavailable' });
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
