import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { MediaError, type PhotoInput, type ReservationStore } from './reservations.js';
import { parseScope, parseUpdate, uuidPattern, type PolicyStore } from './policies.js';
import { membershipContext, peerCall, type MediaAccess } from './access.js';

export interface MediaDependencies {
  store: ReservationStore;
  policies: PolicyStore;
  access: MediaAccess;
}

// Share problem responses across policy and reservation handlers. Provider and
// SQL errors are intentionally replaced with a stable, non-sensitive failure.
function fail(error: unknown, request: FastifyRequest, reply: FastifyReply) {
  const failure = error instanceof MediaError ? error : new MediaError(503, 'DEPENDENCY_UNAVAILABLE', 'Media database or authorization is unavailable');
  return reply.code(failure.status).type('application/problem+json').send({
    type: `urn:circleup:error:${failure.status}`, title: failure.message,
    status: failure.status, code: failure.code, requestId: request.id,
  });
}

function idempotencyKey(request: FastifyRequest) {
  const key = request.headers['idempotency-key'];
  if (typeof key !== 'string' || key.length < 16 || key.length > 512) {
    throw new MediaError(400, 'INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key must contain 16–512 characters');
  }
  return key;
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

  app.get<{ Querystring: { scopeType?: string; scopeId?: string } }>('/v1/admin/policies/media', async (request, reply) => {
    try {
      if (!dependencies) throw new MediaError(503, 'DEPENDENCY_UNAVAILABLE', 'Media adapters are not configured');
      const user = await peerCall(() => dependencies.access.authenticate(request.headers.authorization));
      const { scopeType, scopeId } = request.query;
      if (Object.keys(request.query).some(key => !['scopeType', 'scopeId'].includes(key))) {
        throw new MediaError(400, 'INVALID_POLICY_INPUT', 'Unexpected policy query parameter');
      }
      const scope = parseScope({ type: scopeType, ...(scopeId !== undefined ? { id: scopeId } : {}) });
      await peerCall(() => dependencies.access.authorizeAdmin(user, scope));
      return await dependencies.policies.read(scope);
    } catch (error) { return fail(error, request, reply); }
  });

  app.put('/v1/admin/policies/media', async (request, reply) => {
    try {
      if (!dependencies) throw new MediaError(503, 'DEPENDENCY_UNAVAILABLE', 'Media adapters are not configured');
      const user = await peerCall(() => dependencies.access.authenticate(request.headers.authorization));
      const input = parseUpdate(request.body);
      const key = idempotencyKey(request);
      await peerCall(() => dependencies.access.authorizeAdmin(user, input.scope));
      return await dependencies.policies.update(user, key, input, request.id);
    } catch (error) { return fail(error, request, reply); }
  });

  app.post<{ Params: { groupId: string }; Body: PhotoInput }>(
    '/v1/groups/:groupId/photos', async (request, reply) => {
      try {
        if (!dependencies) throw new MediaError(503, 'DEPENDENCY_UNAVAILABLE', 'Media adapters are not configured');
        const user = await peerCall(() => dependencies.access.authenticate(request.headers.authorization));
        const groupId = request.params.groupId.toLowerCase();
        if (!uuidPattern.test(groupId)) {
          throw new MediaError(400, 'INVALID_GROUP', 'groupId must be a UUID');
        }
        const key = idempotencyKey(request);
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
        const context = membershipContext(await peerCall(() => dependencies.access.membership(user, groupId)));
        return reply.code(201).send(await dependencies.store.reserve(user, groupId, key, body, context));
      } catch (error) {
        return fail(error, request, reply);
      }
    },
  );
}
