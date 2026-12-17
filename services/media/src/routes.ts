import type { FastifyInstance } from 'fastify';
import { MediaError, type MediaPolicy, type PhotoInput, type ReservationStore } from './reservations.js';

export interface MediaDependencies {
  store: ReservationStore;
  access: {
    authenticate(authorization?: string): Promise<string>;
    authorize(userId: string, groupId: string): Promise<MediaPolicy>;
  };
}

export function register(app: FastifyInstance, dependencies?: MediaDependencies) {
  app.addHook('onRequest', async (request, reply) => {
    if (request.url.split('?')[0] !== '/readyz') return;
    try {
      if (!dependencies) throw new Error('Media dependencies not configured');
      await dependencies.store.ready();
    } catch {
      return reply.code(503).send({ service: 'media', status: 'not-ready' });
    }
  });

  app.post<{ Params: { groupId: string }; Body: PhotoInput }>(
    '/v1/groups/:groupId/photos', async (request, reply) => {
      try {
        if (!dependencies) throw new MediaError(503, 'DEPENDENCY_UNAVAILABLE', 'Media adapters are not configured');
        const user = await dependencies.access.authenticate(request.headers.authorization);
        const { groupId } = request.params;
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(groupId)) {
          throw new MediaError(400, 'INVALID_GROUP', 'groupId must be a UUID');
        }
        const key = request.headers['idempotency-key'];
        if (typeof key !== 'string' || key.length < 16 || key.length > 512) {
          throw new MediaError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key must contain 16–512 characters');
        }
        const body = request.body;
        if (!body || typeof body !== 'object' || Array.isArray(body) ||
            Object.keys(body).some((name) => !['contentType', 'bytes', 'caption'].includes(name)) ||
            typeof body.contentType !== 'string' ||
            !Number.isSafeInteger(body.bytes) || body.bytes <= 0 ||
            (body.caption !== undefined && (typeof body.caption !== 'string' || body.caption.length < 1 || body.caption.length > 200))) {
          throw new MediaError(400, 'INVALID_PHOTO_INPUT', 'Provide positive integer bytes, contentType and an optional 1–200 character caption');
        }
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(body.contentType)) {
          throw new MediaError(415, 'UNSUPPORTED_IMAGE_TYPE', 'Only JPEG, PNG and WebP are supported');
        }
        const policy = await dependencies.access.authorize(user, groupId);
        if (!Number.isSafeInteger(policy.imageMaxBytes) || policy.imageMaxBytes <= 0 ||
            !Number.isSafeInteger(policy.groupStorageMaxBytes) || policy.groupStorageMaxBytes <= 0) {
          throw new MediaError(503, 'INVALID_POLICY', 'Media policy is unavailable');
        }
        return reply.code(201).send(await dependencies.store.reserve(user, groupId.toLowerCase(), key, body, policy));
      } catch (error) {
        const failure = error instanceof MediaError ? error : new MediaError(503, 'DEPENDENCY_UNAVAILABLE', 'Media database, authorization or policy is unavailable');
        return reply.code(failure.status).type('application/problem+json').send({
          type: `urn:circleup:error:${failure.status}`, title: failure.message,
          status: failure.status, code: failure.code, requestId: request.id,
        });
      }
    },
  );
}
