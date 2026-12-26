import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Membership = {
  active: boolean;
  role: number;
  groupFeaturesAvailable: boolean;
  blocksOther?: boolean;
};

/** Authenticate to Groups with the Notifications service certificate. */
export class ReminderMembership {
  private readonly client: grpc.Client;
  private readonly method: grpc.MethodDefinition<
    { groupId: string; userId: string; otherUserId: string }, Membership
  >;

  constructor(address: string, tlsDir: string) {
    const service = loadSync('docs v2/internal.proto')[
      'circleup.internal.v1.MembershipService'
    ] as grpc.ServiceDefinition;
    this.method = service.CheckMembership as typeof this.method;
    this.client = new grpc.Client(address, grpc.credentials.createSsl(
      readFileSync(join(tlsDir, 'ca.pem')),
      readFileSync(join(tlsDir, 'key.pem')),
      readFileSync(join(tlsDir, 'cert.pem')),
    ));
  }

  /** Is this person a current member of an active circle, who did not block the other one? */
  eligible(groupId: string, userId: string, otherUserId = ''): Promise<boolean> {
    return new Promise((resolve, reject) => {
      this.client.makeUnaryRequest(
        this.method.path,
        this.method.requestSerialize,
        this.method.responseDeserialize,
        { groupId, userId, otherUserId },
        { deadline: Date.now() + 1200 },
        (error, member) => {
          if (error?.code === grpc.status.NOT_FOUND) return resolve(false);
          if (error) return reject(Error('Membership unavailable'));
          resolve(!!member?.active && !!member.groupFeaturesAvailable &&
            (member.role === 1 || member.role === 2) && !member.blocksOther);
        },
      );
    });
  }

  async canDeliver(groupId: string, senderId: string, recipientId: string): Promise<boolean> {
    if (senderId === recipientId) return false;
    const members = await Promise.all([
      this.eligible(groupId, senderId), this.eligible(groupId, recipientId, senderId),
    ]);
    return members.every(Boolean);
  }

  ready(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.client.waitForReady(Date.now() + 1200, error =>
        error ? reject(Error('Membership unavailable')) : resolve());
    });
  }

  close(): void { this.client.close(); }
}
