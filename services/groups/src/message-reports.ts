import type { FastifyInstance, FastifyRequest } from 'fastify';
import { adminFor, requirePolicyAdmin } from '../../../packages/member-auth/requests.js';
import { MemberError } from '../../../packages/member-auth/server.js';
import { queueGroupNotice } from './activity-events.js';
import { getPool } from './db.js';
import { fail, transaction } from './joining.js';
import { GrpcMessageReports, type MessageReportGate } from './message-reports-grpc.js';

/** Only reported messages may be read/removed through the administrator API. */
export function messageReportRoutes(
  app: FastifyInstance,
  options: { gate?: MessageReportGate; admin?(request: FastifyRequest): string } = {},
) {
  let gate = options.gate;
  app.addHook('onClose', async () => { gate?.close?.(); });

  // The combined local launcher learns Admin's dynamic private port after Groups starts.
  function reportGate() {
    const address = process.env.GROUPS_ADMIN_REPORT_ADDRESS;
    const directory = process.env.GROUPS_ADMIN_REPORT_TLS_DIR;
    if (!gate && address && directory) gate = new GrpcMessageReports(address, directory);
    return gate;
  }

  function admin(request: FastifyRequest) {
    if (options.admin) return options.admin(request);
    if (!adminFor(request)) throw new MemberError(401, 'INVALID_SESSION');
    return requirePolicyAdmin(request, 'reports', { type: 'global' }).userId;
  }

  for (const operation of ['preview', 'remove'] as const) {
    app.route<{ Params: { messageId: string }; Body: { reason: string } }>({
      method: operation === 'preview' ? 'GET' : 'POST',
      url: '/v1/admin/messages/:messageId/' + operation,
      schema: {
        params: { type: 'object', required: ['messageId'], properties: { messageId: { type: 'string', format: 'uuid' } } },
        querystring: { type: 'object', additionalProperties: false, properties: {} },
        ...(operation === 'remove' ? { body: {
          type: 'object', additionalProperties: false, required: ['reason'],
          properties: { reason: { type: 'string', minLength: 1, maxLength: 1000 } },
        } } : {}),
      },
      handler: async (request, reply) => {
        reply.header('Cache-Control', 'private, no-store');
        const adminId = admin(request);
        let reports: MessageReportGate | undefined;
        try { reports = reportGate(); } catch { fail(503); }
        if (!reports) fail(503);
        const reason = operation === 'remove' ? request.body.reason.trim() : undefined;
        if (operation === 'remove' && !reason) fail(400);
        const messageId = request.params.messageId.toLowerCase();
        // Like photo previews, no content is released until Admin confirms and audits access.
        const { rows: [message] } = await getPool().query<{
          id: string; group_id: string; body: string; created_at: Date;
        }>('SELECT id,group_id,body,created_at FROM group_messages WHERE id=$1', [messageId]);
        if (!message) {
          if (operation === 'remove') return reply.code(204).send();
          fail(404);
        }
        let allowed: boolean;
        try { allowed = await reports.record(adminId, messageId, operation, reason); }
        catch { fail(503); }
        if (!allowed) fail(404);
        if (operation === 'preview') return {
          id: message.id, body: message.body, createdAt: message.created_at,
        };
        await transaction(async db => {
          const removed = await db.query('DELETE FROM group_messages WHERE id=$1 RETURNING group_id', [messageId]);
          if (removed.rowCount) await queueGroupNotice(db, { type: 'chat.changed', groupId: message.group_id });
        });
        return reply.code(204).send();
      },
    });
  }
}
