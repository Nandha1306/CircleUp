import type { FastifyRequest } from 'fastify';
import { MediaError } from './errors.js';
import { uuidPattern, type PolicyContext, type Scope } from './policies.js';

/** Groups' answer about one user in one group. */
export interface Membership extends PolicyContext {
  active: boolean;
  role: 'member' | 'owner';
  groupFeaturesAvailable: boolean;
}

// Inject verified Identity and mTLS Groups adapters at composition time. Neither
// browser headers nor local policy edits establish membership/admin privileges.
/** The login, membership and admin checks Media depends on. */
export interface MediaAccess {
  authenticate(authorization?: string, request?: FastifyRequest): Promise<string>;
  membership(userId: string, groupId: string): Promise<Membership>;
  authorizeAdmin(userId: string, scope: Scope, request?: FastifyRequest): Promise<void>;
  /** Global reports permission. A setup without this check gets no admin photo removal. */
  authorizeReports?(userId: string, request?: FastifyRequest): Promise<void>;
}

// Bound peer calls without retaining request processing after a timeout. Real
// adapters must also pass deadlines/cancellation to their network transports.
/** Run a call to another service and give up with 503 after the timeout. */
export async function peerCall<T>(work: () => Promise<T>, timeoutMs = 2000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      Promise.resolve().then(work),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new MediaError(
                503,
                'DEPENDENCY_UNAVAILABLE',
                'Media authorization is unavailable'
              )
            ),
          timeoutMs
        );
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Refuse non-members and bad answers, and return the context used to pick the policy. */
export function membershipContext(
  membership: Membership,
  allowDisabled = false
): PolicyContext {
  if (typeof membership.active !== 'boolean') {
    throw new MediaError(503, 'INVALID_MEMBERSHIP', 'Membership decision is unavailable');
  }

  if (!membership.active) {
    throw new MediaError(404, 'NOT_A_MEMBER', 'Group is unavailable');
  }

  if (
    typeof membership.groupFeaturesAvailable !== 'boolean' ||
    !['member', 'owner'].includes(membership.role) ||
    !/^[A-Z]{2}$/.test(membership.region) ||
    (membership.organizationId !== undefined &&
      !uuidPattern.test(membership.organizationId))
  ) {
    throw new MediaError(503, 'INVALID_MEMBERSHIP', 'Membership decision is unavailable');
  }

  if (!membership.groupFeaturesAvailable && !allowDisabled) {
    throw new MediaError(403, 'GROUP_UNAVAILABLE', 'Group features are unavailable');
  }

  return {
    region: membership.region,
    ...(membership.organizationId
      ? { organizationId: membership.organizationId.toLowerCase() }
      : {})
  };
}
