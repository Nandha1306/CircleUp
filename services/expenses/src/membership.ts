import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ExpenseError } from './errors.js';

/** What Groups says about a user in a group. */
export type ExpenseMember = {
  active: boolean;
  groupFeaturesAvailable: boolean;
  role: number;
  currency: string;
  region?: string;
  organizationId?: string;
};

export type SchoolExpenseContext = {
  authorized: boolean;
  students: { userId: string; displayName: string }[];
};

/** gRPC client for Groups, using mTLS outside local development. */
export function createMembershipClient() {
  const service = loadSync('docs v2/internal.proto')[
    'circleup.internal.v1.MembershipService'
  ] as grpc.ServiceDefinition;

  const Client = grpc.makeGenericClientConstructor(service, 'MembershipService');
  const local = process.env.CIRCLEUP_LOCAL === '1' && process.env.NODE_ENV !== 'production';
  const directory = process.env.EXPENSES_GROUPS_TLS_DIR;

  const credentials =
    local && !directory
      ? grpc.credentials.createInsecure()
      : (() => {
          const path = directory ?? '/run/tls';

          return grpc.credentials.createSsl(
            readFileSync(join(path, 'ca.pem')),
            readFileSync(join(path, 'key.pem')),
            readFileSync(join(path, 'cert.pem')),
          );
        })();

  const client = new Client(
    process.env.EXPENSES_GROUPS_TARGET ?? (local ? '127.0.0.1:9102' : 'groups:9102'),
    credentials,
  );

  /** Ask Groups about one user, waiting at most 1.2 seconds. */
  function membership(groupId: string, userId: string): Promise<ExpenseMember> {
    return new Promise((resolve, reject) => {
      client.CheckMembership(
        { groupId, userId },
        { deadline: Date.now() + 1200 },
        (error: grpc.ServiceError | null, member: ExpenseMember) => {
          if (error) {
            return reject(
              new ExpenseError(
                error.code === grpc.status.NOT_FOUND ? 404 : 503,
                error.code === grpc.status.NOT_FOUND ? 'GROUP_NOT_FOUND' : 'MEMBERSHIP_UNAVAILABLE',
              ),
            );
          }

          resolve(member);
        },
      );
    });
  }

  /** Ask Groups for a fresh teacher and joined-roster authorization decision. */
  function schoolExpenseContext(groupId: string, userId: string): Promise<SchoolExpenseContext> {
    return new Promise((resolve, reject) => {
      client.GetSchoolExpenseContext(
        { groupId, userId },
        { deadline: Date.now() + 3500 },
        (error: grpc.ServiceError | null, context?: SchoolExpenseContext) => {
          if (
            error || typeof context?.authorized !== 'boolean' ||
            (context.students !== undefined && !Array.isArray(context.students))
          ) {
            return reject(new ExpenseError(503, 'SCHOOL_CONTEXT_UNAVAILABLE'));
          }
          resolve({ ...context, students: context.students ?? [] });
        },
      );
    });
  }

  /** Check the Groups server is reachable, for the readiness probe. */
  function ready() {
    return new Promise<void>((resolve, reject) => {
      client.waitForReady(Date.now() + 1200, error =>
        error ? reject(new ExpenseError(503, 'MEMBERSHIP_UNAVAILABLE')) : resolve(),
      );
    });
  }

  return { membership, schoolExpenseContext, ready, close: () => client.close() };
}
