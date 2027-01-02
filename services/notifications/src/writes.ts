import type { Principal } from './auth.js';
import { isPushEndpoint } from './browser-push.js';
import type { FastifyInstance } from 'fastify';
import {
  removeDevice,
  markRead,
  saveDevice,
  type Device
} from './repositories/writes.js';
import {
  changeParentLock,
  ParentLockError,
  parentLockState,
  savePreferenceState,
  type GuardianChecker,
  type PreferenceValues,
} from './parent-locks.js';
import { getPool } from './db.js';

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

// Check the exact union before writing. Coercing strings to booleans could opt a user in.
function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(value, key))
  ;
}

/** True when the body is exactly a valid settings object. */
function preferences(body: unknown): body is PreferenceValues {
  return exact(body, ['email', 'push', 'mutedGroupIds']) &&
    typeof body.email === 'boolean' &&
    typeof body.push === 'boolean' &&
    Array.isArray(body.mutedGroupIds) &&
    body.mutedGroupIds.every(id => typeof id === 'string' && uuid.test(id))
  ;
}

/** True when the body is exactly a valid browser or phone registration. */
function device(body: unknown): body is Device {
  if (exact(body, ['platform', 'token'])) {
    return (
      body.platform === 'android' || body.platform === 'ios') &&
      typeof body.token === 'string' &&
      body.token.length >= 16 &&
      body.token.length <= 512
    ;
  }

  if (!exact(body, ['platform', 'webPush']) || body.platform !== 'web') return false;
  const sub = body.webPush;

  if (
    !exact(sub, ['endpoint', 'p256dh', 'auth']) ||
    typeof sub.endpoint !== 'string' ||
    /\s/.test(sub.endpoint)
  ) {
    return false;
  }

  return isPushEndpoint(sub.endpoint) &&
    typeof sub.p256dh === 'string' &&
    !!sub.p256dh.trim() &&
    typeof sub.auth === 'string' &&
    !!sub.auth.trim()
  ;
}

/** Register notification writes and the authenticated parent-lock routes. */
export function registerWrites(
  app: FastifyInstance,
  authenticate: Principal,
  identity?: GuardianChecker,
) {
  app.delete<{ Params: { id: string } }>('/v1/notifications/devices/:id', async (request, reply) => {
    const user = await authenticate(request);
    if (!user) return reply.code(401).send({ status: 401, code: 'HTTP_401' });
    if (!uuid.test(request.params.id)) return reply.code(400).send({ status: 400, code: 'HTTP_400' });
    await removeDevice(user, request.params.id);
    return reply.code(204).send();
  });

  // All writes use the same trusted principal as the reader. Never accept an owner from JSON.
  for (const path of [
    '/v1/notifications/:id/read',
    '/v1/notifications/devices/:id',
    '/v1/notifications/preferences'
  ]) {
    app.put<{ Params: { id?: string } }>(path, async (request, reply) => {
      const problem = (status: number, title: string) =>
        reply
          .code(status)
          .type('application/problem+json')
          .send({
            type: 'urn:circleup:error:' + status,
            title,
            status,
            code: 'HTTP_' + status,
            requestId: request.id
          });

      const user = await authenticate(request);

      if (!user) return problem(401, 'Authentication required');
      const { id } = request.params;

      if (id !== undefined && !uuid.test(id)) return problem(400, 'Invalid identifier');
      const body = request.body;

      try {
        if (path.endsWith('/read')) {
          const result = await markRead(user, id!);
          if (!result.rowCount) return problem(404, 'Notification unavailable');
        } else if (path.endsWith('/preferences')) {
          if (!preferences(body)) return problem(400, 'Invalid preferences');
          return reply.send(await savePreferenceState(getPool(), user, body, identity));
        } else {
          if (!device(body)) return problem(400, 'Invalid device');
          const result = await saveDevice(user, id!, body);
          if (!result.rowCount) return problem(404, 'Device unavailable');
        }

        return reply.code(204).send();
      } catch (error) {
        if (error instanceof ParentLockError && error.code === 'preferences_locked') {
          return reply
            .code(403)
            .type('application/problem+json')
            .send({
              type: 'urn:circleup:error:403',
              title: 'Locked by your parent',
              status: 403,
              code: 'PARENT_NOTIFICATION_LOCKED',
              requestId: request.id,
            });
        }
        if (error instanceof ParentLockError && error.code === 'identity_unavailable') {
          return reply
            .code(503)
            .type('application/problem+json')
            .send({
              type: 'urn:circleup:error:503',
              title: 'Guardian status is temporarily unavailable',
              status: 503,
              code: 'IDENTITY_UNAVAILABLE',
              requestId: request.id,
            });
        }
        return problem(503, 'Notifications temporarily unavailable');
      }
    });
  }

  const lockPath = '/v1/notifications/children/:childId/parent-lock';

  app.get<{ Params: { childId: string } }>(lockPath, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const guardianId = await authenticate(request);
    if (!guardianId) return reply.code(401).send({ status: 401, code: 'HTTP_401' });
    if (!uuid.test(request.params.childId)) return reply.code(400).send({ status: 400, code: 'HTTP_400' });

    try {
      return await parentLockState(getPool(), guardianId, request.params.childId, identity);
    } catch (error) {
      if (error instanceof ParentLockError && error.code === 'guardian_required') {
        return reply.code(403).send({ status: 403, code: 'ACTIVE_GUARDIAN_REQUIRED' });
      }
      return error instanceof ParentLockError
        ? reply.code(503).send({ status: 503, code: 'IDENTITY_UNAVAILABLE' })
        : reply.code(503).send({ status: 503, code: 'HTTP_503' });
    }
  });

  app.put<{ Params: { childId: string } }>(lockPath, async (request, reply) => {
    const guardianId = await authenticate(request);
    if (!guardianId) return reply.code(401).send({ status: 401, code: 'HTTP_401' });
    if (!uuid.test(request.params.childId)) return reply.code(400).send({ status: 400, code: 'HTTP_400' });

    try {
      return await changeParentLock(getPool(), guardianId, request.params.childId, true, identity);
    } catch (error) {
      if (error instanceof ParentLockError && error.code === 'guardian_required') {
        return reply.code(403).send({ status: 403, code: 'ACTIVE_GUARDIAN_REQUIRED' });
      }
      return error instanceof ParentLockError
        ? reply.code(503).send({ status: 503, code: 'IDENTITY_UNAVAILABLE' })
        : reply.code(503).send({ status: 503, code: 'HTTP_503' });
    }
  });

  app.delete<{ Params: { childId: string } }>(lockPath, async (request, reply) => {
    const guardianId = await authenticate(request);
    if (!guardianId) return reply.code(401).send({ status: 401, code: 'HTTP_401' });
    if (!uuid.test(request.params.childId)) return reply.code(400).send({ status: 400, code: 'HTTP_400' });

    try {
      return await changeParentLock(getPool(), guardianId, request.params.childId, false, identity);
    } catch (error) {
      if (error instanceof ParentLockError && error.code === 'guardian_required') {
        return reply.code(403).send({ status: 403, code: 'ACTIVE_GUARDIAN_REQUIRED' });
      }
      return error instanceof ParentLockError
        ? reply.code(503).send({ status: 503, code: 'IDENTITY_UNAVAILABLE' })
        : reply.code(503).send({ status: 503, code: 'HTTP_503' });
    }
  });
}
