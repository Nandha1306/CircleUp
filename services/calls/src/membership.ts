import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fail } from './errors.js';

/** What Groups says about a user; role 2 is owner. */
export interface Member {
  active: boolean;
  role: number;
  groupFeaturesAvailable: boolean;
  region: string;
  organizationId?: string;
  /** Blocks in either direction, sent only when a second person was named. */
  blocksOther?: boolean;
  blockedByOther?: boolean;
}

/** The Groups check Calls depends on, replaceable in tests. */
export interface Membership {
  check(groupId: string, userId: string, otherUserId?: string): Promise<Member>;
  close(): void;
}

/** Ask Groups over gRPC; production always uses mutual TLS. */
export function groupsMembership(): Membership {
  const local = process.env.CIRCLEUP_LOCAL === '1' && process.env.NODE_ENV !== 'production';
  const tlsDirectory = process.env.CALLS_GROUPS_TLS_DIR;

  const credentials =
    local && !tlsDirectory
      ? grpc.credentials.createInsecure()
      : grpc.credentials.createSsl(
          readFileSync(join(tlsDirectory ?? '/run/tls', 'ca.pem')),
          readFileSync(join(tlsDirectory ?? '/run/tls', 'key.pem')),
          readFileSync(join(tlsDirectory ?? '/run/tls', 'cert.pem')),
        );

  const service = loadSync('docs v2/internal.proto')[
    'circleup.internal.v1.MembershipService'
  ] as grpc.ServiceDefinition;

  const Client = grpc.makeGenericClientConstructor(service, 'MembershipService');

  const client = new Client(
    process.env.CALLS_GROUPS_TARGET ?? (local ? 'localhost:9102' : 'groups:9102'),
    credentials,
  );

  return {
    /** Return the current decision; an unreachable Groups service means 503. */
    check(groupId, userId, otherUserId = '') {
      return new Promise((resolve, reject) => {
        client.CheckMembership(
          { groupId, userId, otherUserId },
          { deadline: Date.now() + 1200 },
          (error: grpc.ServiceError | null, member: Member) => {
            if (!error) {
              return resolve({ ...member, organizationId: member.organizationId?.toLowerCase() });
            }

            const unknown = error.code === grpc.status.NOT_FOUND;

            reject(
              Object.assign(new Error('Membership check failed'), {
                statusCode: unknown ? 404 : 503,
                code: unknown ? 'UNKNOWN_GROUP' : 'DEPENDENCY_UNAVAILABLE',
              }),
            );
          },
        );
      });
    },

    /** Release the gRPC channel on shutdown. */
    close: () => client.close(),
  };
}

/** Allow only active members; new calls and joins also need group features. */
export async function requireMember(
  membership: Membership,
  groupId: string,
  userId: string,
  needsFeatures: boolean,
): Promise<Member> {
  const member = await membership.check(groupId, userId);

  if (!member.active) return fail(403, 'MEMBERSHIP_REQUIRED');
  if (needsFeatures && !member.groupFeaturesAvailable) return fail(403, 'GROUP_UNAVAILABLE');

  return member;
}
