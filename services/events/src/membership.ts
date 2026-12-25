import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Request = { groupId: string; userId: string };

/** Groups' answer about one user. */
type Decision = {
  active: boolean;
  role: string;
  groupFeaturesAvailable: boolean;
  region: string;
  organizationId?: string;
};

type Tls = { caPath: string; certPath: string; keyPath: string };

/** gRPC client that asks Groups whether a user may use a group's events. */
export class EventMembership {
  private readonly client: grpc.Client;
  private readonly method: grpc.MethodDefinition<Request, Decision>;

  /** Connect to Groups with the Events service certificate (mTLS). */
  constructor(address: string, tls: Tls | string) {
    if (!/^[a-zA-Z0-9.-]+:\d+$/.test(address)) throw Error('Invalid Groups address');

    const files =
      typeof tls === 'string'
        ? {
            caPath: join(tls, 'ca.pem'),
            certPath: join(tls, 'cert.pem'),
            keyPath: join(tls, 'key.pem'),
          }
        : tls;

    this.client = new grpc.Client(
      address,
      grpc.credentials.createSsl(
        readFileSync(files.caPath),
        readFileSync(files.keyPath),
        readFileSync(files.certPath),
      ),
    );

    const service = loadSync('docs v2/internal.proto', { enums: String, defaults: true })[
      'circleup.internal.v1.MembershipService'
    ] as grpc.ServiceDefinition;

    this.method = service.CheckMembership as grpc.MethodDefinition<Request, Decision>;
  }

  /** Check Groups is reachable. */
  ready() {
    return new Promise<void>((resolve, reject) => {
      this.client.waitForReady(Date.now() + 1500, error => error ? reject(error) : resolve());
    });
  }

  /** Ask Groups about one user, waiting at most 1.5 seconds. */
  membership(userId: string, groupId: string) {
    return new Promise<Decision>((resolve, reject) => {
      this.client.makeUnaryRequest(
        this.method.path,
        this.method.requestSerialize,
        this.method.responseDeserialize,
        { userId, groupId },
        { deadline: Date.now() + 1500 },
        (error, result: Decision | undefined) => {
          if (error?.code === grpc.status.NOT_FOUND) return reject(Error('unknown_group'));
          if (error || !result) return reject(Error('groups_unavailable'));

          if (result.active && !['ROLE_MEMBER', 'ROLE_OWNER'].includes(result.role)) {
            return reject(Error('invalid_membership'));
          }

          resolve({ ...result, role: result.role === 'ROLE_OWNER' ? 'owner' : 'member' });
        },
      );
    });
  }

  /** Close the gRPC connection. */
  close() {
    this.client.close();
  }
}
