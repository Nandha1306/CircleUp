import {
  Client,
  credentials,
  loadPackageDefinition,
  type ClientUnaryCall,
  type ServiceClientConstructor,
  type ServiceError,
} from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { MediaError } from './errors.js';
import type { Membership } from './access.js';

interface WireMembership {
  active: boolean;
  role: string;
  group_features_available: boolean;
  region: string;
  organization_id?: string;
}
type MembershipClient = Client & {
  checkMembership(
    input: { group_id: string; user_id: string },
    options: { deadline: Date },
    callback: (error: ServiceError | null, result?: WireMembership) => void,
  ): ClientUnaryCall;
};

// This implements the existing private protobuf contract; it does not invent
// Identity's missing session verification or admin MFA integration contract.
export class GrpcMembership {
  private client: MembershipClient;
  constructor(options: {
    address: string;
    caPath: string;
    certPath: string;
    keyPath: string;
    protoPath?: string;
  }) {
    if (!/^[a-zA-Z0-9.-]+:\d+$/.test(options.address))
      throw new Error('Use a configured Groups host:port');

    const definition = loadSync(options.protoPath ?? 'docs v2/internal.proto', {
      keepCase: true,
      longs: String,
      enums: String,
      defaults: true,
      oneofs: true,
    });

    const rpc = loadPackageDefinition(definition) as unknown as {
      circleup: { internal: { v1: { MembershipService: ServiceClientConstructor } } };
    };

    this.client = new rpc.circleup.internal.v1.MembershipService(
      options.address,
      credentials.createSsl(
        readFileSync(options.caPath),
        readFileSync(options.keyPath),
        readFileSync(options.certPath),
      ),
      { 'grpc.max_receive_message_length': 64 * 1024, 'grpc.max_send_message_length': 64 * 1024 },
    ) as unknown as MembershipClient;
  }

  /** Check that Groups can be reached. */
  async ready() {
    await new Promise<void>((resolve, reject) =>
      this.client.waitForReady(new Date(Date.now() + 1500), error =>
        error
          ? reject(new MediaError(503, 'GROUPS_UNAVAILABLE', 'Groups membership is unavailable'))
          : resolve(),
      ),
    );
  }

  /** Ask Groups whether this person is a member and which rules apply. */
  async membership(userId: string, groupId: string): Promise<Membership> {
    return new Promise((resolve, reject) => {
      this.client.checkMembership(
        { user_id: userId, group_id: groupId },
        { deadline: new Date(Date.now() + 1500) },
        (error, result) => {
          if (error || !result)
            return reject(
              new MediaError(503, 'GROUPS_UNAVAILABLE', 'Groups membership is unavailable'),
            );
          if (result.active && !['ROLE_MEMBER', 'ROLE_OWNER'].includes(result.role))
            return reject(
              new MediaError(503, 'INVALID_MEMBERSHIP', 'Membership decision is unavailable'),
            );

          resolve({
            active: result.active,
            role: result.role === 'ROLE_OWNER' ? 'owner' : 'member',
            groupFeaturesAvailable: result.group_features_available,
            region: result.region,
            ...(result.organization_id ? { organizationId: result.organization_id } : {}),
          });
        },
      );
    });
  }

  close() {
    this.client.close();
  }
}
