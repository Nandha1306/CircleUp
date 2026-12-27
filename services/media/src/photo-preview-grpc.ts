import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { MediaError } from './errors.js';

type PreviewRequest = { photoId: string; adminId: string };
type PreviewResponse = { allowed: boolean };

/** Asks Admin, over mutual TLS, whether an admin may look at a photo right now. */
export class GrpcPhotoPreviews {
  private readonly client: grpc.Client;
  private readonly method: grpc.MethodDefinition<PreviewRequest, PreviewResponse>;

  constructor(options: {
    address: string;
    caPath: string;
    certPath: string;
    keyPath: string;
    protoPath?: string;
  }) {
    if (!/^[a-zA-Z0-9.-]+:\d+$/.test(options.address)) {
      throw new Error('Use a configured Admin host:port');
    }

    const service = loadSync(options.protoPath ?? 'docs v2/internal.proto')[
      'circleup.internal.v1.PhotoReportService'
    ] as grpc.ServiceDefinition;

    this.method = service.RecordPhotoPreview as typeof this.method;
    this.client = new grpc.Client(
      options.address,
      grpc.credentials.createSsl(
        readFileSync(options.caPath),
        readFileSync(options.keyPath),
        readFileSync(options.certPath),
      ),
    );
  }

  /** True only when a report about the photo is open; Admin has then saved the audit entry. */
  async record(adminId: string, photoId: string): Promise<boolean> {
    return new Promise((resolve, reject) => {
      this.client.makeUnaryRequest(
        this.method.path,
        this.method.requestSerialize,
        this.method.responseDeserialize,
        { adminId, photoId },
        { deadline: Date.now() + 1500 },
        (error, answer) =>
          error
            ? reject(new MediaError(503, 'REPORTS_UNAVAILABLE', 'Report status is unavailable'))
            : resolve(answer?.allowed === true),
      );
    });
  }

  close() {
    this.client.close();
  }
}
