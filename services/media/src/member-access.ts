import type { FastifyRequest } from 'fastify';
import {
  adminFor,
  memberFor,
  requirePolicyAdmin
} from '../../../packages/member-auth/requests.js';
import type { MediaAccess, Membership } from './access.js';
import { MediaError } from './errors.js';

/** Consume only principals established by the shared verified request hook. */
export function memberAccess(peer: {
  membership(userId: string, groupId: string): Promise<Membership>;
}): MediaAccess {
  return {
    async authenticate(_authorization?: string, request?: FastifyRequest) {
      const actor = request && (memberFor(request) ?? adminFor(request));
      if (!actor) throw new MediaError(401, 'UNAUTHENTICATED', 'Sign in first');
      return actor.userId;
    },
    membership: (userId, groupId) => peer.membership(userId, groupId),
    async authorizeAdmin(userId, scope, request) {
      if (!request || adminFor(request)?.userId !== userId) {
        throw new MediaError(403, 'ADMIN_REQUIRED', 'Scoped administrator required');
      }

      try {
        requirePolicyAdmin(request, 'media', scope);
      } catch {
        throw new MediaError(403, 'ADMIN_SCOPE_DENIED', 'Media policy scope denied');
      }
    },
    /** Only an admin with the global reports permission may act on a reported photo. */
    async authorizeReports(userId, request) {
      if (!request || adminFor(request)?.userId !== userId) {
        throw new MediaError(403, 'ADMIN_REQUIRED', 'Scoped administrator required');
      }

      try {
        requirePolicyAdmin(request, 'reports', { type: 'global' });
      } catch {
        throw new MediaError(403, 'ADMIN_SCOPE_DENIED', 'Reports permission required');
      }
    },
  };
}
