import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';

/** Fields of the StartEventCall request. */
type Request = {
  groupId: string;
  eventId: string;
  actorId: string;
  idempotencyKey: string;
  video: boolean;
};

/** Calls' reply; the 64-bit time arrives as an object with toString(). */
type Reply = { callId: string; expiresAtUnixMs: { toString(): string } };
type Tls = { caPath: string; certPath: string; keyPath: string };

/** Ask Calls to start an event call using the Events service certificate. */
export class EventCalls {
  private readonly client: grpc.Client;
  private readonly method: grpc.MethodDefinition<Request, Reply>;

  /** Load the Events certificate and the shared Calls RPC definition. */
  constructor(address: string, tls: Tls) {
    if (!/^[a-zA-Z0-9.-]+:\d+$/.test(address)) throw Error('Invalid Calls address');

    this.client = new grpc.Client(
      address,
      grpc.credentials.createSsl(
        readFileSync(tls.caPath),
        readFileSync(tls.keyPath),
        readFileSync(tls.certPath),
      ),
    );

    const service = loadSync('docs v2/internal.proto', { enums: String, defaults: true })[
      'circleup.internal.v1.CallControlService'
    ] as grpc.ServiceDefinition;

    this.method = service.StartEventCall as grpc.MethodDefinition<Request, Reply>;
  }

  /** Start or safely retry the same event call request. */
  start(request: Request): Promise<{ callId: string; expiresAt: string }> {
    return new Promise((resolve, reject) => {
      this.client.makeUnaryRequest(
        this.method.path,
        this.method.requestSerialize,
        this.method.responseDeserialize,
        request,
        { deadline: Date.now() + 1500 },
        (error, result) => {
          if (error) {
            if (error.code === grpc.status.ALREADY_EXISTS) {
              return reject(Error('call_already_active'));
            }

            if (error.code === grpc.status.FAILED_PRECONDITION) {
              return reject(Error('idempotency_conflict'));
            }

            if (error.code === grpc.status.PERMISSION_DENIED) {
              return reject(
                Error(error.details === 'SERVICE_NOT_ALLOWED' ? 'calls_misconfigured' : 'denied'),
              );
            }

            if (error.code === grpc.status.NOT_FOUND) return reject(Error('unknown_group'));

            return reject(Error('calls_unavailable'));
          }

          if (!result) return reject(Error('calls_unavailable'));

          const expiresAtUnixMs = Number(result.expiresAtUnixMs.toString());

          if (!Number.isSafeInteger(expiresAtUnixMs)) return reject(Error('calls_unavailable'));

          const expiresAt = new Date(expiresAtUnixMs);

          if (!Number.isFinite(expiresAt.getTime())) return reject(Error('calls_unavailable'));

          resolve({ callId: result.callId, expiresAt: expiresAt.toISOString() });
        },
      );
    });
  }

  /** Release the private gRPC channel during Events shutdown. */
  close() {
    this.client.close();
  }
}
