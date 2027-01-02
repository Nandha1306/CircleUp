import {
  policyRead,
  policyMatch,
  installSnapshotValidators,
} from '../../../packages/server/policy-http.js';
import { installMembers, memberMode } from '../../../packages/member-auth/requests.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { MediaError, type PhotoInput, type ReservationStore } from './reservations.js';
import { parseScope, parseUpdate, uuidPattern, type PolicyStore } from './policies.js';
import { membershipContext, peerCall, type MediaAccess } from './access.js';
import { uploadBodyLimit } from './objects.js';
import type { UploadStore } from './uploads.js';
import type { PolicyContext } from './policies.js';
import type { AlbumStore } from './albums.js';
import type { DeletionStore } from './deletions.js';
import type { OutboxDispatcher } from './outbox.js';
import type { FolderStore } from './folders.js';
import { memberExport } from './export.js';
import { startErasure } from '../../../packages/member-auth/erasure.js';
import { eraseMember } from './erasure.js';
import { transaction } from './transaction.js';

export interface MediaDependencies {
  store: ReservationStore;
  policies: PolicyStore;
  access: MediaAccess;
  pool?: Pool;
  uploads?: UploadStore;
  albums?: AlbumStore;
  folders?: FolderStore;
  deletions?: DeletionStore;
  /** Asks Admin for an open report. Without it, nobody can preview a photo. */
  previews?: { record(adminId: string, photoId: string): Promise<boolean> };
  outbox?: OutboxDispatcher;
  membershipPeer?: { ready(): Promise<void> };
}

// Share problem responses across policy and reservation handlers. Provider and
// SQL errors are intentionally replaced with a stable, non-sensitive failure.
function fail(error: unknown, request: FastifyRequest, reply: FastifyReply) {
  const failure =
    error instanceof MediaError
      ? error
      : (error as { statusCode?: number })?.statusCode === 412
        ? new MediaError(412, 'VERSION_CONFLICT', 'Version precondition failed')
        : new MediaError(
            503,
            'DEPENDENCY_UNAVAILABLE',
            'Media database or authorization is unavailable',
          );

  return reply
    .code(failure.status)
    .type('application/problem+json')
    .send({
      type: `urn:circleup:error:${failure.status}`,
      title: failure.message,
      status: failure.status,
      code: failure.code,
      requestId: request.id,
    });
}

/** Read the key that makes a repeated request safe. */
function idempotencyKey(request: FastifyRequest) {
  const key = request.headers['idempotency-key'];

  if (typeof key !== 'string' || key.length < 16 || key.length > 512) {
    throw new MediaError(
      400,
      'INVALID_IDEMPOTENCY_KEY',
      'Idempotency-Key must contain 16–512 characters',
    );
  }

  return key;
}

/** Add the photo, folder and admin limit routes. */
export function register(app: FastifyInstance, dependencies?: MediaDependencies) {
  installSnapshotValidators(app);
  // Upload authorization must exist before the upload route buffers image bytes.
  if (memberMode()) installMembers(app, 'onRequest');

  const pool = dependencies?.pool;

  app.get<{ Params: { groupId: string } }>(
    '/v1/groups/:groupId/media/availability',
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store');

      try {
        if (!dependencies || !pool) throw Error('Media unavailable');
        const groupId = request.params.groupId.toLowerCase();
        if (!uuidPattern.test(groupId)) throw new MediaError(400, 'INVALID_GROUP', 'Invalid group');
        const userId = await dependencies.access.authenticate(request.headers.authorization, request);
        const member = await peerCall(() => dependencies.access.membership(userId, groupId));
        const context = membershipContext(member, true);
        const policy = await transaction(pool, client => dependencies.policies.effective(client, context));

        return { enabled: member.groupFeaturesAvailable && policy.enabled };
      } catch (error) {
        return fail(error, request, reply);
      }
    },
  );
  if (pool) startErasure(app, 'media', member => eraseMember(pool, member.userId));

  app.addHook('onRequest', async (request, reply) => {
    if (request.url.split('?')[0] !== '/readyz') return;

    try {
      if (!dependencies?.uploads) throw new Error('Media dependencies not configured');
      await dependencies.store.ready();
      await dependencies.uploads.ready();
      await dependencies.folders?.ready();
      await dependencies.outbox?.ready();
      await dependencies.membershipPeer?.ready();
    } catch {
      return reply.code(503).send({ service: 'media', status: 'not-ready' });
    }
  });

  // Transport errors happen before handlers; keep their responses within the
  // same public problem contract as domain errors (including request IDs).
  app.setErrorHandler((error, request, reply) => {
    const status =
      error && typeof error === 'object' && 'statusCode' in error ? error.statusCode : undefined;

    return fail(
      new MediaError(
        status === 413 ? 413 : status === 415 ? 415 : status === 400 ? 400 : 503,
        status === 413
          ? 'IMAGE_TOO_LARGE'
          : status === 415
            ? 'UNSUPPORTED_IMAGE_TYPE'
            : 'INVALID_REQUEST',
        status === 413
          ? 'Upload exceeds the transport limit'
          : status === 415
            ? 'Unsupported content type'
            : 'Request could not be processed',
      ),
      request,
      reply,
    );
  });

  app.addContentTypeParser(
    ['image/jpeg', 'image/png', 'image/webp'],
    { parseAs: 'buffer', bodyLimit: uploadBodyLimit },
    (_request, body, done) => done(null, body),
  );

  // Download metadata for non-deleted photos uploaded by this signed-in member.
  app.get('/v1/media/export', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');

    try {
      if (!dependencies) {
        throw new MediaError(503, 'DEPENDENCY_UNAVAILABLE', 'Media export is unavailable');
      }

      const user = await peerCall(() =>
        dependencies.access.authenticate(request.headers.authorization, request),
      );

      if (!dependencies.pool) {
        throw new MediaError(503, 'DEPENDENCY_UNAVAILABLE', 'Media export is unavailable');
      }

      return await memberExport(dependencies.pool, user);
    } catch (error) {
      return fail(error, request, reply);
    }
  });

  type PhotoRequest = FastifyRequest<{ Params: { groupId: string; photoId: string } }>;
  const callers = new WeakMap<FastifyRequest, { user: string; context: PolicyContext }>();

  // Check membership before buffering any upload. This also runs for every
  // completion retry, so a former member cannot reuse a successful receipt.
  async function photoCaller(request: PhotoRequest, reply: FastifyReply) {
    try {
      if (!dependencies?.uploads)
        throw new MediaError(
          503,
          'DEPENDENCY_UNAVAILABLE',
          'Private upload adapters are not configured',
        );

      const user = await peerCall(() =>
        dependencies.access.authenticate(request.headers.authorization, request),
      );

      request.params.groupId = request.params.groupId.toLowerCase();
      request.params.photoId = request.params.photoId.toLowerCase();

      if (!uuidPattern.test(request.params.groupId) || !uuidPattern.test(request.params.photoId)) {
        throw new MediaError(400, 'INVALID_PHOTO_PATH', 'groupId and photoId must be UUIDs');
      }

      const context = membershipContext(
        await peerCall(() => dependencies.access.membership(user, request.params.groupId)),
      );

      callers.set(request, { user, context });
    } catch (error) {
      return fail(error, request, reply);
    }
  }

  app.put<{ Params: { groupId: string; photoId: string } }>(
    '/v1/groups/:groupId/photos/:photoId/upload',
    { bodyLimit: uploadBodyLimit, onRequest: photoCaller },
    async (request, reply) => {
      try {
        const caller = callers.get(request)!;
        const token = request.headers['upload-token'];

        if (typeof token !== 'string' || token.length < 16 || token.length > 512) {
          throw new MediaError(
            400,
            'INVALID_UPLOAD_TOKEN',
            'Upload-Token must contain 16–512 characters',
          );
        }

        const type = request.headers['content-type']?.split(';')[0].trim().toLowerCase();

        if (!type || !['image/jpeg', 'image/png', 'image/webp'].includes(type)) {
          throw new MediaError(
            415,
            'UNSUPPORTED_IMAGE_TYPE',
            'Only JPEG, PNG and WebP are supported',
          );
        }

        if (!Buffer.isBuffer(request.body) || !request.body.length)
          throw new MediaError(400, 'EMPTY_UPLOAD', 'Provide image bytes');

        await dependencies!.uploads!.upload(
          caller.user,
          request.params.groupId,
          request.params.photoId,
          token,
          type,
          request.body,
          caller.context,
        );

        return reply.code(204).send();
      } catch (error) {
        return fail(error, request, reply);
      }
    },
  );

  app.post<{ Params: { groupId: string; photoId: string } }>(
    '/v1/groups/:groupId/photos/:photoId/complete',
    { onRequest: photoCaller },
    async (request, reply) => {
      try {
        const caller = callers.get(request)!;
        const key = idempotencyKey(request);
        if (request.body !== undefined && request.body !== null)
          throw new MediaError(400, 'INVALID_REQUEST', 'Completion has no request body');
        return reply
          .code(202)
          .send(
            await dependencies!.uploads!.complete(
              caller.user,
              request.params.groupId,
              request.params.photoId,
              key,
              caller.context,
              request.id,
            ),
          );
      } catch (error) {
        return fail(error, request, reply);
      }
    },
  );

  app.delete<{ Params: { groupId: string; photoId: string } }>(
    '/v1/groups/:groupId/photos/:photoId',
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store');

      try {
        if (!dependencies?.deletions)
          throw new MediaError(503, 'DEPENDENCY_UNAVAILABLE', 'Deletion adapters are unavailable');

        const user = await peerCall(() =>
          dependencies.access.authenticate(request.headers.authorization, request),
        );

        const group = request.params.groupId.toLowerCase();
        const photo = request.params.photoId.toLowerCase();

        if (
          !uuidPattern.test(group) ||
          !uuidPattern.test(photo) ||
          Object.keys(request.query as object).length ||
          (request.body !== undefined && request.body !== null)
        ) {
          throw new MediaError(
            400,
            'INVALID_PHOTO_PATH',
            'Use group and photo UUIDs without a body or query',
          );
        }

        const key = idempotencyKey(request);
        const membership = await peerCall(() => dependencies.access.membership(user, group));
        membershipContext(membership, true);
        await dependencies.deletions.delete(user, group, photo, key, membership.role, request.id);
        return reply.code(204).send();
      } catch (error) {
        return fail(error, request, reply);
      }
    },
  );

  /** The admin behind a reported-photo request. Checked before anything about the photo. */
  async function reportsAdmin(request: FastifyRequest, access: MediaAccess) {
    const user = await peerCall(() => access.authenticate(request.headers.authorization, request));

    // A setup without the reports check refuses everyone.
    if (!access.authorizeReports)
      throw new MediaError(403, 'ADMIN_SCOPE_DENIED', 'Reports permission required');

    await peerCall(() => access.authorizeReports!(user, request));

    return user;
  }

  /** The photo UUID from the path of a reported-photo request. */
  function reportedPhoto(request: FastifyRequest<{ Params: { photoId: string } }>) {
    const photo = request.params.photoId.toLowerCase();

    if (!uuidPattern.test(photo) || Object.keys(request.query as object).length)
      throw new MediaError(400, 'INVALID_PHOTO_PATH', 'Use a photo UUID without a query');

    return photo;
  }

  // One look at a reported photo. Media cannot see reports, so Admin confirms that one is open.
  app.get<{ Params: { photoId: string } }>(
    '/v1/admin/photos/:photoId/preview',
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff');

      try {
        if (!dependencies?.albums || !dependencies.previews)
          throw new MediaError(503, 'DEPENDENCY_UNAVAILABLE', 'Photo previews are unavailable');

        const { access, albums, previews } = dependencies;
        const user = await reportsAdmin(request, access);
        const photo = reportedPhoto(request);
        const bytes = await albums.reported(photo);

        // Asked last: the answer is fresh, and a photo that cannot be read leaves no audit entry.
        if (!(await peerCall(() => previews.record(user, photo))))
          throw new MediaError(404, 'NO_OPEN_REPORT', 'No open report about this photo');

        return reply.type('image/webp').send(bytes);
      } catch (error) {
        return fail(error, request, reply);
      }
    },
  );

  // Removal of a reported photo, with the reason that the Audit page shows.
  app.post<{ Params: { photoId: string } }>(
    '/v1/admin/photos/:photoId/remove',
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store');

      try {
        if (!dependencies?.deletions)
          throw new MediaError(503, 'DEPENDENCY_UNAVAILABLE', 'Deletion adapters are unavailable');

        const user = await reportsAdmin(request, dependencies.access);
        const photo = reportedPhoto(request);
        const body = request.body as { reason?: unknown } | null | undefined;
        const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';

        if (!reason || reason.length > 1000 || Object.keys(body!).length !== 1)
          throw new MediaError(400, 'INVALID_REASON', 'Give only a reason of 1 to 1000 characters');

        await dependencies.deletions.removeByAdmin(
          user,
          photo,
          idempotencyKey(request),
          reason,
          request.id,
        );

        return reply.code(204).send();
      } catch (error) {
        return fail(error, request, reply);
      }
    },
  );

  // Fresh authorization on every metadata/content request; no public storage URL
  // or bearer query parameter can bypass current group membership.
  async function albumCaller(request: FastifyRequest, group: string) {
    if (!dependencies?.albums)
      throw new MediaError(503, 'DEPENDENCY_UNAVAILABLE', 'Album adapters are unavailable');

    const user = await peerCall(() =>
      dependencies.access.authenticate(request.headers.authorization, request),
    );

    if (!uuidPattern.test(group))
      throw new MediaError(400, 'INVALID_GROUP', 'groupId must be a UUID');

    const context = membershipContext(
      await peerCall(() => dependencies.access.membership(user, group)),
    );

    return { user, context };
  }

  /** Check the caller's membership, and ownership when the action needs it. */
  async function folderCaller(request: FastifyRequest, group: string, ownerOnly = false) {
    if (!dependencies?.folders)
      throw new MediaError(503, 'DEPENDENCY_UNAVAILABLE', 'Folder adapters are unavailable');

    const user = await peerCall(() =>
      dependencies.access.authenticate(request.headers.authorization, request),
    );

    if (!uuidPattern.test(group))
      throw new MediaError(400, 'INVALID_GROUP', 'groupId must be a UUID');
    const membership = await peerCall(() => dependencies.access.membership(user, group));
    const context = membershipContext(membership);
    if (ownerOnly && membership.role !== 'owner')
      throw new MediaError(403, 'FOLDER_OWNER_REQUIRED', 'Only the group owner can manage folders');
    return { user, role: membership.role, context };
  }

  app.get<{ Params: { groupId: string }; Querystring: { limit?: string; cursor?: string } }>(
    '/v1/groups/:groupId/folders',
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store');

      try {
        const group = request.params.groupId.toLowerCase();
        const caller = await folderCaller(request, group);
        const limit = request.query.limit === undefined ? 25 : Number(request.query.limit);
        if (
          Object.keys(request.query).some(key => !['limit', 'cursor'].includes(key)) ||
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > 100 ||
          (request.query.cursor !== undefined && typeof request.query.cursor !== 'string')
        )
          throw new MediaError(400, 'INVALID_PAGE', 'Use limit 1 to 100 and an optional cursor');
        return await dependencies!.folders!.list(
          group,
          caller.context,
          limit,
          request.query.cursor,
        );
      } catch (error) {
        return fail(error, request, reply);
      }
    },
  );

  app.post<{ Params: { groupId: string } }>(
    '/v1/groups/:groupId/folders',
    async (request, reply) => {
      try {
        reply.header('Cache-Control', 'private, no-store');
        const group = request.params.groupId.toLowerCase();
        const caller = await folderCaller(request, group, true);
        const body = request.body as Record<string, unknown>;
        if (
          Object.keys(request.query as object).length ||
          !body ||
          Object.keys(body).length !== 1 ||
          typeof body.name !== 'string' ||
          body.name.trim().length < 1 ||
          body.name.trim().length > 80
        )
          throw new MediaError(
            400,
            'INVALID_FOLDER',
            'Folder name must contain 1 to 80 characters and no query parameters',
          );

        const result = await dependencies!.folders!.mutate(
          caller.user,
          group,
          null,
          'create',
          { name: body.name.trim() },
          idempotencyKey(request),
          caller.role,
          caller.context,
          request.id,
        );

        return reply.code(201).send(result);
      } catch (error) {
        return fail(error, request, reply);
      }
    },
  );

  app.patch<{ Params: { groupId: string; folderId: string } }>(
    '/v1/groups/:groupId/folders/:folderId',
    async (request, reply) => {
      try {
        reply.header('Cache-Control', 'private, no-store');
        const group = request.params.groupId.toLowerCase();
        const folder = request.params.folderId.toLowerCase();
        const caller = await folderCaller(request, group, true);
        const body = request.body as Record<string, unknown>;
        if (
          !uuidPattern.test(folder) ||
          Object.keys(request.query as object).length ||
          !body ||
          Object.keys(body).length !== 1 ||
          typeof body.name !== 'string' ||
          !body.name.trim() ||
          body.name.trim().length > 80
        )
          throw new MediaError(
            400,
            'INVALID_FOLDER',
            'Provide a folder UUID and a 1 to 80 character name without query parameters',
          );
        return await dependencies!.folders!.mutate(
          caller.user,
          group,
          folder,
          'rename',
          { name: body.name.trim() },
          idempotencyKey(request),
          caller.role,
          caller.context,
          request.id,
        );
      } catch (error) {
        return fail(error, request, reply);
      }
    },
  );

  app.delete<{ Params: { groupId: string; folderId: string } }>(
    '/v1/groups/:groupId/folders/:folderId',
    async (request, reply) => {
      try {
        reply.header('Cache-Control', 'private, no-store');
        const group = request.params.groupId.toLowerCase();
        const folder = request.params.folderId.toLowerCase();
        const caller = await folderCaller(request, group, true);
        if (
          !uuidPattern.test(folder) ||
          Object.keys(request.query as object).length ||
          (request.body !== undefined && request.body !== null)
        )
          throw new MediaError(400, 'INVALID_FOLDER', 'Use a folder UUID without a body or query');

        await dependencies!.folders!.mutate(
          caller.user,
          group,
          folder,
          'delete',
          {},
          idempotencyKey(request),
          caller.role,
          caller.context,
          request.id,
        );

        return reply.code(204).send();
      } catch (error) {
        return fail(error, request, reply);
      }
    },
  );

  app.put<{ Params: { groupId: string; folderId: string } }>(
    '/v1/groups/:groupId/folders/:folderId/cover',
    async (request, reply) => {
      try {
        reply.header('Cache-Control', 'private, no-store');
        const group = request.params.groupId.toLowerCase();
        const folder = request.params.folderId.toLowerCase();
        const caller = await folderCaller(request, group, true);
        const body = request.body as Record<string, unknown>;
        if (
          !uuidPattern.test(folder) ||
          Object.keys(request.query as object).length ||
          !body ||
          Object.keys(body).length !== 1 ||
          !(
            body.photoId === null ||
            (typeof body.photoId === 'string' && uuidPattern.test(body.photoId))
          )
        )
          throw new MediaError(
            400,
            'INVALID_FOLDER_COVER',
            'Provide a ready photoId or null to clear the cover without query parameters',
          );
        return await dependencies!.folders!.mutate(
          caller.user,
          group,
          folder,
          'cover',
          { photoId: body.photoId },
          idempotencyKey(request),
          caller.role,
          caller.context,
          request.id,
        );
      } catch (error) {
        return fail(error, request, reply);
      }
    },
  );

  app.put<{ Params: { groupId: string; photoId: string } }>(
    '/v1/groups/:groupId/photos/:photoId/folder',
    async (request, reply) => {
      try {
        reply.header('Cache-Control', 'private, no-store');
        const group = request.params.groupId.toLowerCase();
        const photoId = request.params.photoId.toLowerCase();
        const caller = await folderCaller(request, group, true);
        const body = request.body as Record<string, unknown>;
        if (
          !uuidPattern.test(photoId) ||
          Object.keys(request.query as object).length ||
          !body ||
          Object.keys(body).length !== 1 ||
          !(
            body.folderId === null ||
            (typeof body.folderId === 'string' && uuidPattern.test(body.folderId))
          )
        )
          throw new MediaError(
            400,
            'INVALID_FOLDER',
            'Provide a folderId or null to unfile the photo without query parameters',
          );

        await dependencies!.folders!.mutate(
          caller.user,
          group,
          body.folderId as string | null,
          'move',
          { photoId, folderId: body.folderId },
          idempotencyKey(request),
          caller.role,
          caller.context,
          request.id,
        );

        return reply.code(204).send();
      } catch (error) {
        return fail(error, request, reply);
      }
    },
  );

  app.get<{
    Params: { groupId: string };
    Querystring: { limit?: string; cursor?: string; folderId?: string };
  }>('/v1/groups/:groupId/photos', async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');

    try {
      const group = request.params.groupId.toLowerCase();
      const caller = await albumCaller(request, group);
      const limit = request.query.limit === undefined ? 25 : Number(request.query.limit);

      const filter =
        request.query.folderId?.toLowerCase() === 'unfiled'
          ? 'unfiled'
          : request.query.folderId?.toLowerCase();

      if (
        Object.keys(request.query).some(key => !['limit', 'cursor', 'folderId'].includes(key)) ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        (request.query.cursor !== undefined && typeof request.query.cursor !== 'string') ||
        (filter !== undefined && filter !== 'unfiled' && !uuidPattern.test(filter))
      )
        throw new MediaError(
          400,
          'INVALID_PAGE',
          'Use limit 1 to 100 and an optional cursor or folderId',
        );
      return await dependencies!.albums!.list(
        group,
        caller.context,
        limit,
        request.query.cursor,
        filter,
        caller.user,
      );
    } catch (error) {
      return fail(error, request, reply);
    }
  });

  app.get<{ Params: { groupId: string; photoId: string } }>(
    '/v1/groups/:groupId/photos/:photoId',
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store');

      try {
        const group = request.params.groupId.toLowerCase(),
          photo = request.params.photoId.toLowerCase();

        const caller = await albumCaller(request, group);
        if (!uuidPattern.test(photo) || Object.keys(request.query as object).length)
          throw new MediaError(
            400,
            'INVALID_PHOTO_PATH',
            'Use a photo UUID without query parameters',
          );
        return await dependencies!.albums!.metadata(caller.user, group, photo, caller.context);
      } catch (error) {
        return fail(error, request, reply);
      }
    },
  );

  app.get<{ Params: { groupId: string; photoId: string }; Querystring: { variant?: string } }>(
    '/v1/groups/:groupId/photos/:photoId/content',
    async (request, reply) => {
      reply
        .header('Cache-Control', 'private, no-store')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Vary', 'Authorization, Cookie');

      try {
        const group = request.params.groupId.toLowerCase(),
          photo = request.params.photoId.toLowerCase();

        const caller = await albumCaller(request, group);
        const variant = request.query.variant;
        if (
          !uuidPattern.test(photo) ||
          !['thumbnail', 'download'].includes(variant ?? '') ||
          Object.keys(request.query).some(key => key !== 'variant')
        )
          throw new MediaError(400, 'INVALID_VARIANT', 'Choose thumbnail or download');

        const bytes = await dependencies!.albums!.content(
          caller.user,
          group,
          photo,
          variant as 'thumbnail' | 'download',
          caller.context,
        );

        // Recheck after provider I/O so a removal during a slow read is denied too.
        await albumCaller(request, group);
        return reply
          .type('image/webp')
          .header(
            'Content-Disposition',
            `${variant === 'download' ? 'attachment' : 'inline'}; filename="${photo}.webp"`,
          )
          .send(bytes);
      } catch (error) {
        return fail(error, request, reply);
      }
    },
  );

  app.get<{ Querystring: { scopeType?: string; scopeId?: string } }>(
    '/v1/admin/policies/media',
    async (request, reply) => {
      try {
        if (!dependencies)
          throw new MediaError(503, 'DEPENDENCY_UNAVAILABLE', 'Media adapters are not configured');

        const user = await peerCall(() =>
          dependencies.access.authenticate(request.headers.authorization, request),
        );

        const { scopeType, scopeId } = request.query;

        if (Object.keys(request.query).some(key => !['scopeType', 'scopeId'].includes(key))) {
          throw new MediaError(400, 'INVALID_POLICY_INPUT', 'Unexpected policy query parameter');
        }

        const scope = parseScope({
          type: scopeType,
          ...(scopeId !== undefined ? { id: scopeId } : {}),
        });

        await peerCall(() => dependencies.access.authorizeAdmin(user, scope, request));
        return policyRead(request, reply, await dependencies.policies.read(scope));
      } catch (error) {
        return fail(error, request, reply);
      }
    },
  );

  app.put('/v1/admin/policies/media', async (request, reply) => {
    try {
      if (!dependencies)
        throw new MediaError(503, 'DEPENDENCY_UNAVAILABLE', 'Media adapters are not configured');

      const user = await peerCall(() =>
        dependencies.access.authenticate(request.headers.authorization, request),
      );

      const input = parseUpdate(request.body);
      const key = idempotencyKey(request);
      await peerCall(() => dependencies.access.authorizeAdmin(user, input.scope, request));
      return await dependencies.policies.update(
        user,
        key,
        input,
        request.id,
        policyMatch(request, input.expectedVersion),
      );
    } catch (error) {
      return fail(error, request, reply);
    }
  });

  app.get('/v1/admin/policies/media/history', async (request, reply) => {
    try {
      if (!dependencies)
        throw new MediaError(503, 'DEPENDENCY_UNAVAILABLE', 'Media adapters are not configured');

      const user = await peerCall(() =>
        dependencies.access.authenticate(request.headers.authorization, request),
      );

      const query = request.query as Record<string, string>;
      if (Object.keys(query).some(key => !['scopeType', 'scopeId', 'before'].includes(key)))
        throw new MediaError(400, 'INVALID_POLICY_INPUT', 'Unexpected query parameter');

      const scope = parseScope({
        type: query.scopeType,
        ...(query.scopeId !== undefined ? { id: query.scopeId } : {}),
      });

      await peerCall(() => dependencies.access.authorizeAdmin(user, scope, request));
      if (query.before && !/^[1-9][0-9]{0,8}$/.test(query.before))
        throw new MediaError(400, 'INVALID_POLICY_INPUT', 'Invalid cursor');
      return await dependencies.policies.history(
        scope,
        query.before ? Number(query.before) : undefined,
      );
    } catch (error) {
      return fail(error, request, reply);
    }
  });

  app.post('/v1/admin/policies/media/rollback', async (request, reply) => {
    try {
      if (!dependencies)
        throw new MediaError(503, 'DEPENDENCY_UNAVAILABLE', 'Media adapters are not configured');

      const user = await peerCall(() =>
        dependencies.access.authenticate(request.headers.authorization, request),
      );

      const body = request.body as {
        scope: unknown;
        version: string;
        expectedVersion: string;
        reason: string;
      };

      if (!body || Object.keys(body).length !== 4 || !/^v[1-9][0-9]{0,8}$/.test(body.version))
        throw new MediaError(400, 'INVALID_POLICY_INPUT', 'Invalid version');
      const scope = parseScope(body.scope);
      await peerCall(() => dependencies.access.authorizeAdmin(user, scope, request));
      return await dependencies.policies.rollback(
        user,
        idempotencyKey(request),
        scope,
        Number(body.version.slice(1)),
        body.expectedVersion,
        body.reason,
        request.id,
        policyMatch(request, body.expectedVersion),
      );
    } catch (error) {
      return fail(error, request, reply);
    }
  });

  app.post<{ Params: { groupId: string }; Body: PhotoInput }>(
    '/v1/groups/:groupId/photos',
    async (request, reply) => {
      try {
        if (!dependencies)
          throw new MediaError(503, 'DEPENDENCY_UNAVAILABLE', 'Media adapters are not configured');

        const user = await peerCall(() =>
          dependencies.access.authenticate(request.headers.authorization, request),
        );

        const groupId = request.params.groupId.toLowerCase();

        if (!uuidPattern.test(groupId)) {
          throw new MediaError(400, 'INVALID_GROUP', 'groupId must be a UUID');
        }

        const key = idempotencyKey(request);
        const body = request.body;

        if (
          !body ||
          typeof body !== 'object' ||
          Array.isArray(body) ||
          Object.keys(body).some(name => !['contentType', 'bytes', 'caption'].includes(name)) ||
          typeof body.contentType !== 'string' ||
          !Number.isSafeInteger(body.bytes) ||
          body.bytes <= 0 ||
          (body.caption !== undefined &&
            (typeof body.caption !== 'string' ||
              body.caption.length < 1 ||
              body.caption.length > 200))
        ) {
          throw new MediaError(
            400,
            'INVALID_PHOTO_INPUT',
            'Provide positive integer bytes, contentType and an optional 1–200 character caption',
          );
        }

        if (!['image/jpeg', 'image/png', 'image/webp'].includes(body.contentType)) {
          throw new MediaError(
            415,
            'UNSUPPORTED_IMAGE_TYPE',
            'Only JPEG, PNG and WebP are supported',
          );
        }

        const context = membershipContext(
          await peerCall(() => dependencies.access.membership(user, groupId)),
        );

        return reply
          .code(201)
          .send(await dependencies.store.reserve(user, groupId, key, body, context));
      } catch (error) {
        return fail(error, request, reply);
      }
    },
  );
}
