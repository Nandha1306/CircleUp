import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { queueGroupNotice } from './activity-events.js';
import { chatDisabled, chatIsEnabled } from './chat-policy.js';
import { transaction } from './joining.js';
import { requireMember } from './messages.js';

const uuid = { type: 'string', format: 'uuid' };
const params = { type: 'object', required: ['groupId'], properties: { groupId: uuid } };

/** Never the caller or someone they blocked, and only people still in the circle. $1 is the circle, $2 the caller. */
const visiblePeople = `JOIN memberships m ON m.group_id=c.group_id AND m.user_id=c.user_id AND m.status='active'
     WHERE c.group_id=$1 AND c.user_id<>$2
       AND NOT EXISTS (SELECT 1 FROM member_blocks WHERE blocker_id=$2 AND blocked_id=c.user_id)`;

/** Who is typing, and the newest message on this page (newest first) that each person has read. */
export async function chatMarks(
  db: Pool | PoolClient,
  groupId: string,
  userId: string,
  page: { id: string; seq: string }[],
): Promise<{ typing: string[]; readBy: { userId: string; messageId: string }[] }> {
  const typing = await db.query<{ user_id: string }>(
    `SELECT c.user_id FROM chat_typing c ${visiblePeople} AND c.until>now() ORDER BY c.user_id`,
    [groupId, userId],
  );

  const reads = await db.query<{ user_id: string; seq: string }>(
    `SELECT c.user_id,c.seq FROM chat_reads c ${visiblePeople} ORDER BY c.user_id`,
    [groupId, userId],
  );

  return {
    typing: typing.rows.map(row => row.user_id),
    // Someone whose mark is older than the whole page is left out.
    readBy: reads.rows.flatMap(row => {
      const message = page.find(item => BigInt(item.seq) <= BigInt(row.seq));
      return message ? [{ userId: row.user_id, messageId: message.id }] : [];
    }),
  };
}

/** Routes for read marks and the typing signal of a circle's chat. */
export function chatMarkRoutes(
  app: FastifyInstance,
  options: { userId(request: Pick<FastifyRequest, 'headers'>): string },
): void {
  const path = '/v1/groups/:groupId/messages';

  /** Run a change for a member while chat is on; false means policy has it off. */
  const whileChatIsOn = (groupId: string, userId: string, change: (db: PoolClient) => Promise<void>) =>
    transaction(async db => {
      await db.query("SELECT pg_advisory_xact_lock_shared(hashtext('groups:scoped-policy'))");
      await requireMember(db, groupId, userId);
      if (!(await chatIsEnabled(db, groupId))) return false;

      await change(db);
      return true;
    });

  app.put<{ Params: { groupId: string }; Body: { messageId: string } }>(
    path + '/read',
    {
      schema: {
        params,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['messageId'],
          properties: { messageId: uuid },
        },
      },
    },
    async (request, reply) => {
      const userId = options.userId(request);
      const { groupId } = request.params;

      const enabled = await whileChatIsOn(groupId, userId, async db => {
        const { rowCount } = await db.query(
          `INSERT INTO chat_reads(group_id,user_id,seq)
           SELECT group_id,$2,seq FROM group_messages WHERE group_id=$1 AND id=$3
           ON CONFLICT(group_id,user_id) DO UPDATE SET seq=excluded.seq,read_at=now()
           WHERE chat_reads.seq<excluded.seq`,
          [groupId, userId, request.body.messageId],
        );

        // Open chats mark again after every reload, so only a moved mark may cause one.
        if (rowCount) await queueGroupNotice(db, { type: 'chat.changed', groupId });
      });

      if (!enabled) return chatDisabled(reply, request.id);

      return reply.code(204).send();
    },
  );

  app.post<{ Params: { groupId: string } }>(
    path + '/typing',
    { schema: { params } },
    async (request, reply) => {
      const userId = options.userId(request);
      const { groupId } = request.params;

      const enabled = await whileChatIsOn(groupId, userId, async db => {
        // A row with more than half its time left stays as it is, so a fast client cannot flood the circle.
        const { rowCount } = await db.query(
          `INSERT INTO chat_typing(group_id,user_id,until) VALUES($1,$2,now()+interval '8 seconds')
           ON CONFLICT(group_id,user_id) DO UPDATE SET until=excluded.until
           WHERE chat_typing.until<=now()+interval '4 seconds'`,
          [groupId, userId],
        );

        // shortcut: each typing report makes open chats load again; fine for our circle sizes.
        if (rowCount) await queueGroupNotice(db, { type: 'chat.changed', groupId });
      });

      if (!enabled) return chatDisabled(reply, request.id);

      return reply.code(204).send();
    },
  );
}
