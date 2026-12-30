import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface MessageReportGate {
  record(adminId: string, messageId: string, action: 'preview' | 'remove', reason?: string): Promise<boolean>;
  close?(): void;
}

/** Groups asks Admin for a current report and an audit receipt over allowlisted mTLS. */
export class GrpcMessageReports implements MessageReportGate {
  private readonly client: grpc.Client;
  private readonly method: grpc.MethodDefinition<object, { allowed: boolean }>;

  constructor(address: string, directory: string) {
    if (!/^[a-zA-Z0-9.-]+:\d+$/.test(address)) throw Error('Invalid Admin report address');
    const definition = loadSync('docs v2/internal.proto')[
      'circleup.internal.v1.MessageReportService'
    ] as grpc.ServiceDefinition;
    this.method = definition.RecordMessageAccess;
    const read = (file: string) => readFileSync(join(directory, file));
    this.client = new grpc.Client(address, grpc.credentials.createSsl(
      read('ca.pem'), read('key.pem'), read('cert.pem'),
    ));
  }

  record(adminId: string, messageId: string, action: 'preview' | 'remove', reason?: string): Promise<boolean> {
    return new Promise((resolve, reject) => this.client.makeUnaryRequest(
      this.method.path, this.method.requestSerialize, this.method.responseDeserialize,
      { adminId, messageId, action, reason: reason ?? '' }, { deadline: Date.now() + 1500 },
      (error, result) => error ? reject(Error('Report status unavailable')) : resolve(result?.allowed === true),
    ));
  }

  close() { this.client.close(); }
}
