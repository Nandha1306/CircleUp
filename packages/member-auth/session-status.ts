import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemberError } from './server.js';

/** Query only Identity's authenticated private API, never its database. */
export class SessionStatusClient {
  private readonly client: grpc.Client;

  private readonly method: grpc.MethodDefinition<
    { userId: string; sessionId: string },
    { active: boolean }
  >;

  /** Prepare the gRPC CheckSession call from the shared proto file. */
  constructor(target: string, credentials: grpc.ChannelCredentials) {
    this.client = new grpc.Client(target, credentials);

    this.method = (
      loadSync('docs v2/internal.proto')[
        'circleup.internal.v1.SessionStatusService'
      ] as grpc.ServiceDefinition
    ).CheckSession as grpc.MethodDefinition<
      { userId: string; sessionId: string },
      { active: boolean }
    >;
  }

  /** Build the client from environment settings, using mTLS certificates. */
  static configured(): SessionStatusClient {
    const directory = process.env.MEMBER_IDENTITY_TLS_DIR ?? '/run/tls';

    return new SessionStatusClient(
      process.env.MEMBER_IDENTITY_TARGET ?? 'identity:9101',
      grpc.credentials.createSsl(
        readFileSync(join(directory, 'ca.pem')),
        readFileSync(join(directory, 'key.pem')),
        readFileSync(join(directory, 'cert.pem')),
      ),
    );
  }

  /** Wait until Identity is reachable. */
  async ready(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.client.waitForReady(Date.now() + 1200, error => error ? reject(error) : resolve());
    });
  }

  /** Fail unless Identity says this session is still active. */
  async check(userId: string, sessionId: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.client.makeUnaryRequest(
        this.method.path,
        this.method.requestSerialize,
        this.method.responseDeserialize,
        { userId, sessionId },
        { deadline: Date.now() + 1200 },
        (error, value: { active: boolean } | undefined) => {
          if (error) reject(new MemberError(503, 'DEPENDENCY_UNAVAILABLE'));
          else if (!value?.active) reject(new MemberError(401, 'INVALID_SESSION'));
          else resolve();
        },
      );
    });
  }

  /** Close the gRPC connection. */
  close(): void {
    this.client.close();
  }
}
