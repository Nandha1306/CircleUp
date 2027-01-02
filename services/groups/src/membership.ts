import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { getPool } from './db.js';
import { inviteEmail, inviteRecipient } from './invite-emails.js';
import { schoolExpenseContext } from './school-expense.js';

const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const fingerprintPattern = /^(?:[0-9a-f]{2}:){31}[0-9a-f]{2}$/i;
const maxMemberPageSize = 200;

function allowedClientFingerprints(variable: string) {
  const configured = process.env[variable];
  if (!configured?.trim()) return new Set<string>();

  const fingerprints = configured.split(',').map(value => value.trim());
  if (fingerprints.some(value => !fingerprintPattern.test(value))) {
    throw new Error(`Invalid ${variable} certificate fingerprint configuration`);
  }

  return new Set(fingerprints.map(value => value.replaceAll(':', '').toUpperCase()));
}

function schoolExpenseFingerprints() {
  const configured = process.env.GROUPS_SCHOOL_EXPENSE_CLIENT_FINGERPRINTS;
  if (!configured?.trim()) return new Set<string>();
  const values = configured.split(',').map(value => value.trim());
  if (values.some(value => !fingerprintPattern.test(value))) {
    throw new Error('Invalid school-expense client certificate fingerprint configuration');
  }
  return new Set(values.map(value => value.replaceAll(':', '').toUpperCase()));
}

function peerFingerprint(call: grpc.ServerUnaryCall<unknown, unknown>) {
  try {
    const raw = call.getAuthContext().sslPeerCertificate?.raw;
    return raw
      ? new X509Certificate(raw).fingerprint256.replaceAll(':', '').toUpperCase()
      : null;
  } catch {
    return null;
  }
}

function decodePageToken(token: string, groupId: string, includeForming: boolean): string | null | undefined {
  if (!token) return null;
  if (token.length > 256 || !/^[A-Za-z0-9_-]+$/.test(token)) return undefined;

  try {
    const decoded = Buffer.from(token, 'base64url').toString('utf8');
    if (Buffer.from(decoded).toString('base64url') !== token) return undefined;

    const match = /^(v1|v2):([0-9a-f-]{36}):([0-9a-f-]{36})$/i.exec(decoded);
    if (
      !match ||
      !uuidPattern.test(match[2]) ||
      !uuidPattern.test(match[3]) ||
      match[2].toLowerCase() !== groupId.toLowerCase() ||
      (match[1].toLowerCase() === 'v2') !== includeForming
    ) {
      return undefined;
    }

    return match[3].toLowerCase();
  } catch {
    return undefined;
  }
}

function encodePageToken(groupId: string, afterUserId: string, includeForming: boolean) {
  return Buffer.from(
    `${includeForming ? 'v2' : 'v1'}:${groupId.toLowerCase()}:${afterUserId.toLowerCase()}`,
  ).toString('base64url');
}

// Left and removed members still count, so somebody can be reported after they are gone.
const reportTargets: Record<string, string> = {
  group: 'SELECT 1 FROM memberships WHERE user_id=$1 AND group_id=$2',
  user: 'SELECT 1 FROM memberships mine JOIN memberships theirs USING(group_id) WHERE mine.user_id=$1 AND theirs.user_id=$2',
  message: `SELECT 1 FROM group_messages m JOIN memberships mine ON mine.group_id=m.group_id
            WHERE mine.user_id=$1 AND m.id=$2`,
};

/** Load the gRPC service definition that other services use to call Groups. */
export function membershipService() {
  const definition = loadSync('docs v2/internal.proto');

  return definition['circleup.internal.v1.MembershipService'] as grpc.ServiceDefinition;
}

/** Start the private gRPC server for membership checks and eligible member pages. */
export async function startMembership(port = 9102) {
  const server = new grpc.Server();
  const allowedCheckMembershipFingerprints = allowedClientFingerprints(
    'GROUPS_MEMBERSHIP_CHECK_CLIENT_FINGERPRINTS',
  );
  const allowedMemberListFingerprints = allowedClientFingerprints(
    'GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS',
  );
  const schoolFingerprints = schoolExpenseFingerprints();
  const inviteEmailFingerprints = allowedClientFingerprints('GROUPS_INVITE_EMAIL_CLIENT_FINGERPRINTS');
  const reportTargetFingerprints = allowedClientFingerprints('GROUPS_REPORT_TARGET_CLIENT_FINGERPRINTS');

  server.addService(membershipService(), {
    CheckReportTarget: async (
      call: grpc.ServerUnaryCall<{ reporterId: string; targetType: string; targetId: string }, unknown>,
      done: grpc.sendUnaryData<unknown>,
    ) => {
      const fingerprint = peerFingerprint(call);
      if (!fingerprint) {
        return done({ code: grpc.status.UNAUTHENTICATED, message: 'Client certificate required' });
      }
      if (!reportTargetFingerprints.has(fingerprint)) {
        return done({ code: grpc.status.PERMISSION_DENIED, message: 'Workload is not authorized' });
      }
      const { reporterId, targetType, targetId } = call.request;
      if (!uuidPattern.test(reporterId) || !uuidPattern.test(targetId) || !Object.hasOwn(reportTargets, targetType)) {
        return done({ code: grpc.status.INVALID_ARGUMENT, message: 'Invalid report target' });
      }
      try {
        const { rowCount } = await getPool().query(reportTargets[targetType] + ' LIMIT 1', [reporterId, targetId]);
        done(null, { exists: !!rowCount });
      } catch {
        done({ code: grpc.status.UNAVAILABLE, message: 'Report target unavailable' });
      }
    },
    GetSchoolExpenseContext: async (
      call: grpc.ServerUnaryCall<{ groupId: string; userId: string }, unknown>,
      done: grpc.sendUnaryData<unknown>,
    ) => {
      const fingerprint = peerFingerprint(call);
      if (!fingerprint) {
        return done({ code: grpc.status.UNAUTHENTICATED, message: 'Client certificate required' });
      }
      if (!schoolFingerprints.has(fingerprint)) {
        return done({ code: grpc.status.PERMISSION_DENIED, message: 'Workload is not authorized' });
      }
      const { groupId, userId } = call.request;
      if (
        typeof groupId !== 'string' || !uuidPattern.test(groupId) ||
        typeof userId !== 'string' || !uuidPattern.test(userId)
      ) {
        return done({ code: grpc.status.INVALID_ARGUMENT, message: 'Invalid school-expense request' });
      }
      try {
        done(null, await schoolExpenseContext(groupId, userId));
      } catch {
        done({ code: grpc.status.UNAVAILABLE, message: 'School expense context unavailable' });
      }
    },
    GetInviteEmail: async (
      call: grpc.ServerUnaryCall<{ inviteId: string }, unknown>,
      done: grpc.sendUnaryData<unknown>,
    ) => {
      const fingerprint = peerFingerprint(call);
      if (!fingerprint) {
        return done({ code: grpc.status.UNAUTHENTICATED, message: 'Client certificate required' });
      }
      if (!inviteEmailFingerprints.has(fingerprint)) {
        return done({ code: grpc.status.PERMISSION_DENIED, message: 'Workload is not authorized' });
      }
      const { inviteId } = call.request;
      if (typeof inviteId !== 'string' || !uuidPattern.test(inviteId)) {
        return done({ code: grpc.status.INVALID_ARGUMENT, message: 'Invalid invitation' });
      }

      try {
        const email = await inviteEmail(inviteId);
        // Unknown, expired, answered and closed all look the same to the caller.
        if (!email) return done({ code: grpc.status.NOT_FOUND, message: 'Invitation is not open' });
        done(null, email);
      } catch {
        done({ code: grpc.status.UNAVAILABLE, message: 'Invitation unavailable' });
      }
    },
    GetInviteRecipient: async (
      call: grpc.ServerUnaryCall<{ inviteId: string }, unknown>,
      done: grpc.sendUnaryData<unknown>,
    ) => {
      const fingerprint = peerFingerprint(call);
      if (!fingerprint) {
        return done({ code: grpc.status.UNAUTHENTICATED, message: 'Client certificate required' });
      }
      if (!inviteEmailFingerprints.has(fingerprint)) {
        return done({ code: grpc.status.PERMISSION_DENIED, message: 'Workload is not authorized' });
      }
      const { inviteId } = call.request;
      if (typeof inviteId !== 'string' || !uuidPattern.test(inviteId)) {
        return done({ code: grpc.status.INVALID_ARGUMENT, message: 'Invalid invitation' });
      }

      try {
        const recipient = await inviteRecipient(inviteId);
        if (!recipient) return done({ code: grpc.status.NOT_FOUND, message: 'Invitation is not open' });
        done(null, { recipient });
      } catch {
        done({ code: grpc.status.UNAVAILABLE, message: 'Invitation unavailable' });
      }
    },
    CheckMembership: async (
      call: grpc.ServerUnaryCall<{ groupId: string; userId: string; otherUserId?: string }, unknown>,
      done: grpc.sendUnaryData<unknown>,
    ) => {
      const fingerprint = peerFingerprint(call);
      if (!fingerprint) {
        return done({
          code: grpc.status.UNAUTHENTICATED,
          message: 'Client certificate required',
        });
      }
      if (!allowedCheckMembershipFingerprints.has(fingerprint)) {
        return done({
          code: grpc.status.PERMISSION_DENIED,
          message: 'Workload is not authorized',
        });
      }

      try {
        // role: 0 none, 1 member, 2 owner. A disabled group counts as no role.
        const {
          rows: [row],
        } = await getPool().query(
          `SELECT g.membership_revision AS revision,g.region,g.currency,g.organization_id AS "organizationId",
 CASE WHEN g.is_disabled THEN 0 WHEN m.role='owner' THEN 2 WHEN m.role='member' THEN 1 ELSE 0 END AS role,
 (SELECT count(*) FROM memberships WHERE group_id=g.id AND status='active')>=(p.settings->>'groupMin')::int AS enough,
 EXISTS(SELECT 1 FROM member_blocks WHERE blocker_id=$2 AND blocked_id=$3) AS "blocksOther",
 EXISTS(SELECT 1 FROM member_blocks WHERE blocker_id=$3 AND blocked_id=$2) AS "blockedByOther",
 g.is_school AS school,
 EXISTS(SELECT 1 FROM class_location_consents c WHERE c.group_id=g.id AND c.child_id=$2) AS "parentAgreedLocation"
 FROM groups g CROSS JOIN LATERAL group_effective_policy(g.region,g.organization_id::text) p LEFT JOIN memberships m ON m.group_id=g.id AND m.user_id=$2 AND m.status='active' WHERE g.id=$1`,
          [call.request.groupId, call.request.userId, call.request.otherUserId || null],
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
    ListEligibleGroupMembers: async (
      call: grpc.ServerUnaryCall<
        { groupId: string; pageSize: number; pageToken: string; includeForming: boolean; causedBy?: string },
        unknown
      >,
      done: grpc.sendUnaryData<unknown>,
    ) => {
      const fingerprint = peerFingerprint(call);
      if (!fingerprint) {
        return done({
          code: grpc.status.UNAUTHENTICATED,
          message: 'Client certificate required',
        });
      }
      if (!allowedMemberListFingerprints.has(fingerprint)) {
        return done({
          code: grpc.status.PERMISSION_DENIED,
          message: 'Workload is not authorized',
        });
      }

      const { groupId, pageSize, pageToken, includeForming = false, causedBy = '' } = call.request;
      if (
        typeof groupId !== 'string' ||
        !uuidPattern.test(groupId) ||
        !Number.isInteger(pageSize) ||
        pageSize < 1 ||
        pageSize > maxMemberPageSize ||
        typeof pageToken !== 'string' ||
        (causedBy !== '' && !uuidPattern.test(causedBy))
      ) {
        return done({
          code: grpc.status.INVALID_ARGUMENT,
          message: 'Invalid member-list arguments',
        });
      }

      const afterUserId = decodePageToken(pageToken, groupId, includeForming);
      if (afterUserId === undefined) {
        return done({
          code: grpc.status.INVALID_ARGUMENT,
          message: 'Invalid continuation token',
        });
      }

      try {
        const { rows } = await getPool().query(
          `WITH eligible_group AS (
             SELECT g.id,
                    NOT g.is_disabled
                      AND ($4::boolean OR (SELECT count(*) FROM memberships
                           WHERE group_id=g.id AND status='active')
                          >= (p.settings->>'groupMin')::int) AS eligible
             FROM groups g
             CROSS JOIN LATERAL group_effective_policy(g.region,g.organization_id::text) p
             WHERE g.id=$1::uuid
           )
           SELECT eligible_group.eligible, page.user_id::text AS "userId"
           FROM eligible_group
           LEFT JOIN LATERAL (
             SELECT m.user_id
             FROM memberships m
             WHERE m.group_id=eligible_group.id
               AND m.status='active'
               AND eligible_group.eligible
               AND ($2::uuid IS NULL OR m.user_id>$2::uuid)
               AND NOT EXISTS (
                 SELECT 1 FROM member_blocks b
                 WHERE b.blocker_id=m.user_id AND b.blocked_id=$5::uuid
               )
             ORDER BY m.user_id
             LIMIT $3::int
           ) page ON true
           ORDER BY page.user_id NULLS LAST`,
          [groupId, afterUserId, pageSize + 1, includeForming, causedBy || null],
        );

        if (rows.length === 0) {
          return done({
            code: grpc.status.NOT_FOUND,
            message: 'Unknown group',
          });
        }

        if (!rows[0].eligible) {
          return done(null, { userIds: [], nextPageToken: '' });
        }

        const userIds = rows
          .map((row: { userId: string | null }) => row.userId)
          .filter((userId: string | null): userId is string => userId !== null);
        const hasNextPage = userIds.length > pageSize;
        const pageUserIds = hasNextPage ? userIds.slice(0, pageSize) : userIds;

        done(null, {
          userIds: pageUserIds,
          nextPageToken: hasNextPage
            ? encodePageToken(groupId, pageUserIds[pageUserIds.length - 1], includeForming)
            : '',
        });
      } catch {
        done({
          code: grpc.status.UNAVAILABLE,
          message: 'Member list unavailable',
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
