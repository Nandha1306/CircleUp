import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { getPool } from './db.js';

/** Load the gRPC service definition that other services use to call Groups. */
export function membershipService() {
  const definition = loadSync('docs v2/internal.proto');

  return definition['circleup.internal.v1.MembershipService'] as grpc.ServiceDefinition;
}

/** Start the private gRPC server that answers "is this user in this group, and with what role?". */
export async function startMembership(port = 9102) {
  const server = new grpc.Server();

  server.addService(membershipService(), {
    CheckMembership: async (
      call: grpc.ServerUnaryCall<{ groupId: string; userId: string }, unknown>,
      done: grpc.sendUnaryData<unknown>,
    ) => {
      try {
        // role: 0 none, 1 member, 2 owner. A disabled group counts as no role.
        const {
          rows: [row],
        } = await getPool().query(
          `SELECT g.membership_revision AS revision,g.region,g.currency,g.organization_id AS "organizationId",
 CASE WHEN g.is_disabled THEN 0 WHEN m.role='owner' THEN 2 WHEN m.role='member' THEN 1 ELSE 0 END AS role,
 (SELECT count(*) FROM memberships WHERE group_id=g.id AND status='active')>=(p.settings->>'groupMin')::int AS enough
 FROM groups g CROSS JOIN LATERAL group_effective_policy(g.region,g.organization_id::text) p LEFT JOIN memberships m ON m.group_id=g.id AND m.user_id=$2 AND m.status='active' WHERE g.id=$1`,
          [call.request.groupId, call.request.userId],
        );

        if (!row) {
          return done({
            code: grpc.status.NOT_FOUND,
            message: 'Unknown group',
          });
        }

        done(null, {
          ...row,
          active: !!row.role,
          groupFeaturesAvailable: !!row.role && row.enough,
        });
      } catch {
        done({
          code: grpc.status.UNAVAILABLE,
          message: 'Membership unavailable',
        });
      }
    },
  });

  // Plain text only for local development; otherwise both sides must present certificates (mTLS).
  const local = process.env.CIRCLEUP_LOCAL === '1' && process.env.NODE_ENV !== 'production';
  const tlsDirectory = process.env.GROUPS_MEMBERSHIP_TLS_DIR ?? '/run/tls';

  const credentials =
    local && !process.env.GROUPS_MEMBERSHIP_TLS_DIR
      ? grpc.ServerCredentials.createInsecure()
      : grpc.ServerCredentials.createSsl(
          readFileSync(tlsDirectory + '/ca.pem'),
          [
            {
              private_key: readFileSync(tlsDirectory + '/key.pem'),
              cert_chain: readFileSync(tlsDirectory + '/cert.pem'),
            },
          ],
          true,
        );

  const bound = await new Promise<number>((resolve, reject) =>
    server.bindAsync((local ? '127.0.0.1' : '0.0.0.0') + ':' + port, credentials, (err, n) =>
      (err ? reject(err) : resolve(n)),
    ),
  );

  return { server, port: bound };
}
