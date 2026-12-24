import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StartEventCallRequest } from '../../services/calls/src/control.js';
import { testCertificates } from './identity-fixtures.js';

export type Certificates = ReturnType<typeof testCertificates>;

/** Write the server certificate files in the layout the Calls service reads. */
export function controlTlsDirectory(certificates: Certificates): string {
  const directory = mkdtempSync(join(tmpdir(), 'circleup-control-'));

  writeFileSync(join(directory, 'ca.pem'), certificates.read('ca.pem'));
  writeFileSync(join(directory, 'key.pem'), certificates.read('server-key.pem'));
  writeFileSync(join(directory, 'cert.pem'), certificates.read('server.pem'));

  return directory;
}

/** Call the private server with one named certificate, or with none at all. */
export async function askControl(
  certificates: Certificates,
  port: number,
  request: StartEventCallRequest,
  client: 'events' | 'other' | 'none' = 'events',
): Promise<{ status: grpc.status; message?: string; callId?: string; expiresAtUnixMs?: number }> {
  const service = loadSync('docs v2/internal.proto')[
    'circleup.internal.v1.CallControlService'
  ] as grpc.ServiceDefinition;
  const Client = grpc.makeGenericClientConstructor(service, 'CallControlService');
  const credentials = client === 'none'
    ? grpc.credentials.createSsl(certificates.read('ca.pem'))
    : grpc.credentials.createSsl(
        certificates.read('ca.pem'),
        certificates.read(`${client}-key.pem`),
        certificates.read(`${client}.pem`),
      );
  const connection = new Client(`localhost:${port}`, credentials);

  try {
    return await new Promise(resolve => {
      connection.StartEventCall(
        request,
        { deadline: Date.now() + 10_000 },
        (error: grpc.ServiceError | null, reply: { callId: string; expiresAtUnixMs: { toString(): string } }) => {
          if (error) return resolve({ status: error.code, message: error.details });

          resolve({
            status: grpc.status.OK,
            callId: reply.callId,
            expiresAtUnixMs: Number(reply.expiresAtUnixMs.toString()),
          });
        },
      );
    });
  } finally {
    connection.close();
  }
}
