import { pushIdentity } from './browser-push.js';
import {
  installMembers,
  memberFor,
  memberMode
} from '../../../packages/member-auth/requests.js';
import { principal } from './auth.js';
import { registerWrites } from './writes.js';
import { registerDocs } from './swagger.js';
import type { FastifyInstance } from 'fastify';
import { closePool, getPool } from './db.js';
import { IdentityActivityGrpc } from './identity-activity-grpc.js';
import type { GuardianChecker } from './parent-locks.js';
import { ParentLockError, readPreferenceState } from './parent-locks.js';
import { join } from 'node:path';
import { memberExport } from './export.js';
import { startErasure } from '../../../packages/member-auth/erasure.js';
import { eraseMember } from './erasure.js';
import { listNotifications, unreadCount, type NotificationCursor } from './repositories/notification.repository.js';

/** Query string of the list endpoint; values arrive as text. */
interface ListNotificationsQuery {
  limit?: string;
  cursor?: string;
}

// The fixed account used in local development.
const DEV_USER_ID = '11111111-1111-4111-8111-111111111111';

/** Decode and check the page cursor sent by the client. */
function decodeCursor(value: string): NotificationCursor {
  const cursor = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));

  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  if (
    !cursor ||
    typeof cursor.id !== 'string' ||
    !uuidPattern.test(cursor.id) ||
    typeof cursor.createdAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(cursor.createdAt) ||
    !Number.isFinite(Date.parse(cursor.createdAt))
  ) {
    throw new Error('Invalid cursor');
  }

  return cursor;
}

/** The local development user id, or nothing outside local mode. */
function localUser() {
  // pnpm dev sets CIRCLEUP_LOCAL and leaves NODE_ENV unset. Deny staging
  // and unknown deployment modes even if someone copied the local flag.
  const mode = process.env.NODE_ENV ?? 'development';

  return process.env.CIRCLEUP_LOCAL === '1' && (mode === 'development' || mode === 'test')
    ? DEV_USER_ID
    : undefined;
}

/** Add the Notifications routes. */
export function register(app: FastifyInstance, options: { identity?: GuardianChecker } = {}) {
  const connected = memberMode();

  if (connected) installMembers(app);

  const authenticate = connected
    ? async (request: import('fastify').FastifyRequest) => memberFor(request)?.userId
    : principal(localUser);

  const identityDirectory = process.env.IDENTITY_NOTIFICATION_TLS_DIR;
  const identityAddress = process.env.MEMBER_IDENTITY_TARGET;
  const identity = options.identity ?? (identityDirectory && identityAddress
    ? new IdentityActivityGrpc({
        address: identityAddress,
        caPath: join(identityDirectory, 'ca.pem'),
        certPath: join(identityDirectory, 'cert.pem'),
        keyPath: join(identityDirectory, 'key.pem'),
      })
    : undefined);

  registerWrites(app, authenticate, identity);
  if (localUser() && !process.env.NOTIFICATIONS_PUBLIC_KEY_FILE) registerDocs(app);

  app.addHook('onClose', async () => {
    if (identity instanceof IdentityActivityGrpc) identity.close();
    await closePool();
  });

  const push = pushIdentity();

  // Browsers need this public key to subscribe; null means browser push is not set up.
  app.get('/v1/notifications/push-key', async (request, reply) => {
    if (!(await authenticate(request))) {
      return reply.code(401).type('application/problem+json').send({
        type: 'urn:circleup:error:401',
        title: 'Authentication required',
        status: 401,
        code: 'HTTP_401',
        requestId: request.id,
      });
    }

    return { publicKey: push?.publicKey ?? null };
  });

  startErasure(app, 'notifications', member => eraseMember(getPool(), member.userId));

  app.get('/v1/notifications/unread-count', async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const userId = await authenticate(request);

    if (!userId) return reply.code(401).send({ status: 401, code: 'HTTP_401' });

    try {
      return { count: await unreadCount(userId) };
    } catch {
      return reply.code(503).send({ status: 503, code: 'HTTP_503' });
    }
  });

  // Download everything Notifications stores about this signed-in member.
  app.get('/v1/notifications/export', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');

    const problem = (status: number, title: string) =>
      reply
        .code(status)
        .type('application/problem+json')
        .send({
          type: `urn:circleup:error:${status}`,
          title,
          status,
          code: `HTTP_${status}`,
          requestId: request.id,
        });

    const userId = await authenticate(request);

    if (!userId) {
      return problem(401, 'Authentication required');
    }

    try {
      return reply.code(200).send(await memberExport(getPool(), userId));
    } catch {
      request.log.error('Failed to export notifications');

      return problem(503, 'Notifications temporarily unavailable');
    }
  });

  // The settings form shows these values first, because saving replaces all of them.
  app.get('/v1/notifications/preferences', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');

    const problem = (status: number, title: string) =>
      reply
        .code(status)
        .type('application/problem+json')
        .send({
          type: `urn:circleup:error:${status}`,
          title,
          status,
          code: `HTTP_${status}`,
          requestId: request.id,
        });

    const userId = await authenticate(request);

    if (!userId) {
      return problem(401, 'Authentication required');
    }

    try {
      return await readPreferenceState(getPool(), userId, identity);
    } catch (error) {
      if (error instanceof ParentLockError && error.code === 'identity_unavailable') {
        return problem(503, 'Guardian status is temporarily unavailable');
      }
      request.log.error('Failed to read notification preferences');

      return problem(503, 'Notifications temporarily unavailable');
    }
  });

  app.get<{ Querystring: ListNotificationsQuery }>(
    '/v1/notifications',
    async (request, reply) => {
      /** Send an error in the standard problem+json shape. */
      function problem(status: number, title: string) {
        return reply
          .code(status)
          .type('application/problem+json')
          .send({
            type: `urn:circleup:error:${status}`,
            title,
            status,
            code: `HTTP_${status}`,
            requestId: request.id,
          });
      }

      const userId = await authenticate(request);

      if (!userId) {
        return problem(401, 'Authentication required');
      }

      const rawLimit = request.query.limit;
      const limit = rawLimit === undefined ? 25 : Number(rawLimit);

      if (
        (rawLimit !== undefined &&
          (typeof rawLimit !== 'string' || !/^\d+$/.test(rawLimit))) ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100
      ) {
        return problem(400, 'Invalid limit');
      }

      let cursor: NotificationCursor | undefined;

      if (request.query.cursor !== undefined) {
        try {
          if (
            typeof request.query.cursor !== 'string' ||
            request.query.cursor.length > 512
          ) {
            throw new Error('Invalid cursor');
          }

          cursor = decodeCursor(request.query.cursor);
        } catch {
          return problem(400, 'Invalid cursor');
        }
      }

      try {
        const notifications = await listNotifications(userId, limit, cursor);

        return reply.code(200).send(notifications);
      } catch {
        request.log.error('Failed to retrieve notifications');

        return problem(503, 'Notifications temporarily unavailable');
      }
    }
  );
}
