import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { queueGroupNotice } from './activity-events.js';
import { chatMarks } from './chat-marks.js';
import { chatDisabled, chatIsEnabled } from './chat-policy.js';
import { getPool } from './db.js';
import { fail, transaction } from './joining.js';

/** One chat message as members receive it. */
interface ChatMessage {
  id: string;
  senderId: string;
  body: string;
  createdAt: Date;
  photoId: string | null;
}

const PAGE_SIZE = 50;
const SENDS_PER_MINUTE = 20;
const fields = 'id,sender_id AS "senderId",body,created_at AS "createdAt",photo_id AS "photoId"';

/** The message as it is answered: photoId appears only when there is a photo. */
function view({ id, senderId, body, createdAt, photoId }: ChatMessage) {
  return { id, senderId, body, createdAt, ...(photoId ? { photoId } : {}) };
}

const uuid = { type: 'string', format: 'uuid' };
const params = { type: 'object', required: ['groupId'], properties: { groupId: uuid } };

/** Answer 404 unless the caller is an active member of an open circle; returns their role. */
export async function requireMember(db: Pool | PoolClient, groupId: string, userId: string): Promise<string> {
  const { rows } = await db.query<{ role: string }>(
    `SELECT m.role FROM memberships m JOIN groups g ON g.id=m.group_id
     WHERE m.group_id=$1 AND m.user_id=$2 AND m.status='active'
       AND NOT g.is_disabled AND g.closed_at IS NULL`,
    [groupId, userId],
  );

  if (!rows.length) fail(404);

  return rows[0].role;
}

/** Routes for the text chat of a circle: read a page, send, and delete. */
export function messageRoutes(
  app: FastifyInstance,
  options: { userId(request: Pick<FastifyRequest, 'headers'>): string },
): void {
  const path = '/v1/groups/:groupId/messages';

  // Newest first. People the reader blocked are left out, and are not told.
  app.get<{ Params: { groupId: string }; Querystring: { cursor?: string } }>(
    path,
    {
      schema: {
        params,
        querystring: {
          type: 'object',
          properties: { cursor: { type: 'string', pattern: '^\\d{1,18}$' } },
        },
      },
    },
    async (request, reply) => {
      const userId = options.userId(request);
      const { groupId } = request.params;

      await requireMember(getPool(), groupId, userId);

      if (!(await chatIsEnabled(getPool(), groupId))) return chatDisabled(reply, request.id);

      const { rows } = await getPool().query<ChatMessage & { seq: string }>(
        `SELECT ${fields},seq FROM group_messages
         WHERE group_id=$1 AND ($2::bigint IS NULL OR seq<$2)
           AND NOT EXISTS (SELECT 1 FROM member_blocks WHERE blocker_id=$3 AND blocked_id=sender_id)
         ORDER BY seq DESC LIMIT ${PAGE_SIZE + 1}`,
        [groupId, request.query.cursor ?? null, userId],
      );

      const page = rows.slice(0, PAGE_SIZE);

      return reply.header('cache-control', 'no-store').send({
        items: page.map(view),
        // One extra row was read only to learn whether an older page exists.
        ...(rows.length > PAGE_SIZE ? { nextCursor: page[PAGE_SIZE - 1].seq } : {}),
        ...(request.query.cursor ? {} : await chatMarks(getPool(), groupId, userId, page)),
      });
    },
  );

  app.get<{ Params: { groupId: string } }>(
    path + '/availability',
    { schema: { params } },
    async (request, reply) => {
      const userId = options.userId(request);
      const { groupId } = request.params;

      await requireMember(getPool(), groupId, userId);

      return reply.header('cache-control', 'no-store').send({ enabled: await chatIsEnabled(getPool(), groupId) });
    },
  );

  app.post<{
    Params: { groupId: string };
    Body: { body?: string; photoId?: string };
    Headers: { 'idempotency-key': string };
  }>(
    path,
    {
      schema: {
        params,
        headers: {
          type: 'object',
          required: ['idempotency-key'],
          properties: { 'idempotency-key': { type: 'string', minLength: 16, maxLength: 512 } },
        },
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            body: { type: 'string', maxLength: 2000 },
            // The length refuses the "urn:uuid:" form, which the database cannot read.
            photoId: { ...uuid, maxLength: 36 },
          },
        },
      },
    },
    async (request, reply) => {
      const userId = options.userId(request);
      const { groupId } = request.params;
      const text = (request.body.body ?? '').trim();
      // The database answers IDs in lowercase, so a repeated request is compared that way.
      const photoId = request.body.photoId?.toLowerCase() ?? null;

      // PostgreSQL text cannot store the \0 character, so it is refused here.
      if ((!text && !photoId) || text.includes('\0')) fail(400);

      const saved = await transaction(async db => {
        // Policy writers take this lock exclusively, so an in-flight send cannot cross a switch-off.
        await db.query("SELECT pg_advisory_xact_lock_shared(hashtext('groups:scoped-policy'))");
        // Two sends by one person wait for each other, so neither can slip past the limit or the key.
        await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['chat:' + userId]);
        await requireMember(db, groupId, userId);
        if (!(await chatIsEnabled(db, groupId))) return null;

        const { rows: [earlier] } = await db.query<ChatMessage>(
          `SELECT ${fields} FROM group_messages WHERE group_id=$1 AND sender_id=$2 AND request_key=$3`,
          [groupId, userId, request.headers['idempotency-key']],
        );

        if (earlier) {
          if (earlier.body !== text || earlier.photoId !== photoId) fail(409);
          return earlier;
        }

        const { rows: [recent] } = await db.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM group_messages
           WHERE sender_id=$1 AND created_at>now()-interval '1 minute'`,
          [userId],
        );

        if (recent.count >= SENDS_PER_MINUTE) fail(429);

        const { rows: [message] } = await db.query<ChatMessage>(
          `INSERT INTO group_messages(group_id,sender_id,body,request_key,photo_id) VALUES($1,$2,$3,$4,$5)
           RETURNING ${fields}`,
          [groupId, userId, text, request.headers['idempotency-key'], photoId],
        );

        await db.query('DELETE FROM chat_typing WHERE group_id=$1 AND user_id=$2', [groupId, userId]);
        await queueGroupNotice(db, { type: 'chat.changed', groupId });

        // Who had seen everything before this message, and who was looking just now.
        const { rows: readers } = await db.query<{ user_id: string; active: boolean }>(
          `SELECT user_id,read_at>now()-interval '60 seconds' AS active FROM chat_reads
           WHERE group_id=$1 AND seq>=(SELECT coalesce(max(seq),0) FROM group_messages WHERE group_id=$1 AND id<>$2)`,
          [groupId, message.id],
        );

        await queueGroupNotice(db, {
          type: 'chat.message',
          groupId,
          actorId: userId,
          activeReaderIds: readers.filter(reader => reader.active).map(reader => reader.user_id),
          caughtUpIds: readers.map(reader => reader.user_id),
        });

        return message;
      });

      if (!saved) return chatDisabled(reply, request.id);

      return reply.code(201).send(view(saved));
    },
  );

  // The sender may take back a message, and the circle owner may remove anyone's.
  app.delete<{ Params: { groupId: string; messageId: string } }>(
    path + '/:messageId',
    {
      schema: {
        params: {
          type: 'object',
          required: ['groupId', 'messageId'],
          properties: { groupId: uuid, messageId: uuid },
        },
      },
    },
    async (request, reply) => {
      const userId = options.userId(request);
      const { groupId, messageId } = request.params;

      const enabled = await transaction(async db => {
        await db.query("SELECT pg_advisory_xact_lock_shared(hashtext('groups:scoped-policy'))");
        const role = await requireMember(db, groupId, userId);
        if (!(await chatIsEnabled(db, groupId))) return false;

        const { rows: [message] } = await db.query<{ sender_id: string }>(
          'SELECT sender_id FROM group_messages WHERE id=$1 AND group_id=$2 FOR UPDATE',
          [messageId, groupId],
        );

        // Already gone is the result the caller wanted, so repeating a delete is harmless.
        if (!message) return true;
        if (message.sender_id !== userId && role !== 'owner') fail(403);

        await db.query('DELETE FROM group_messages WHERE id=$1', [messageId]);
        await queueGroupNotice(db, { type: 'chat.changed', groupId });
        return true;
      });

      if (!enabled) return chatDisabled(reply, request.id);

      return reply.code(204).send();
    },
  );
}
