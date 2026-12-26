import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { ExpenseError } from './errors.js';
import type { Parent } from './guardians.js';
import type { ExpenseMember } from './membership.js';
import { assertEnabled } from './repository.js';
import {
  createParentRequest, decideParentRequest, getParentRequest, listParentRequests,
  parseParentRequest, type ParentPaymentRequest,
} from './parent-payments.js';
import { normalizedId } from './split.js';

type GuardianLookup = {
  active(parentId: string, childId: string): Promise<boolean>;
  parents(childId: string): Promise<Parent[]>;
};
type Dependencies = {
  pool?: pg.Pool;
  caller(request: FastifyRequest): Promise<string>;
  authorize(groupId: string, userId: string): Promise<ExpenseMember>;
  key(request: FastifyRequest): string;
  noQuery(request: FastifyRequest): void;
  guardian(): GuardianLookup;
};

/** Parent access is limited to requests addressed to them, independently of group membership. */
export function parentPaymentRoutes(app: FastifyInstance, dependencies: Dependencies) {
  const { caller, authorize, key, noQuery, guardian } = dependencies;
  function database() {
    if (!dependencies.pool) throw new ExpenseError(503, 'EXPENSES_UNAVAILABLE');
    return dependencies.pool;
  }
  async function enabled(actor: ExpenseMember) {
    const client = await database().connect();
    try { await assertEnabled(client, actor); }
    finally { client.release(); }
  }
  function sameContext(child: ExpenseMember, creditor: ExpenseMember, currency = child.currency) {
    if (child.currency !== currency || creditor.currency !== currency) {
      throw new ExpenseError(409, 'GROUP_CURRENCY_CHANGED');
    }
    if (child.region !== creditor.region || child.organizationId !== creditor.organizationId) {
      throw new ExpenseError(503, 'GROUP_POLICY_CONTEXT_UNAVAILABLE');
    }
  }
  function pagination(request: FastifyRequest) {
    const query = request.query as Record<string, unknown>;
    const { limit = '25', cursor } = query;
    if (
      Object.keys(query).some(field => field !== 'limit' && field !== 'cursor') ||
      typeof limit !== 'string' || !/^[1-9][0-9]*$/.test(limit) || /[^0-9]/.test(limit) ||
      Number(limit) > 100 || (cursor !== undefined && typeof cursor !== 'string')
    ) throw new ExpenseError(400, 'INVALID_PAGINATION');
    return { limit: Number(limit), cursor: cursor as string | undefined };
  }

  app.get<{ Params: { groupId: string } }>(
    '/v1/groups/:groupId/parent-payment-context',
    async (request, reply) => {
      const childId = await caller(request);
      const groupId = normalizedId(request.params.groupId);
      noQuery(request);
      const actor = await authorize(groupId, childId);
      await enabled(actor);
      return reply.header('Cache-Control', 'no-store').send({
        parents: await guardian().parents(childId), currency: actor.currency,
      });
    },
  );

  app.post<{ Params: { groupId: string }; Body: unknown }>(
    '/v1/groups/:groupId/parent-payment-requests',
    async (request, reply) => {
      const childId = await caller(request);
      const groupId = normalizedId(request.params.groupId);
      noQuery(request);
      const requestKey = key(request);
      const input = parseParentRequest(request.body);
      if (childId === input.toUserId) throw new ExpenseError(400, 'SELF_SETTLEMENT');
      const actor = await authorize(groupId, childId);
      const creditor = await authorize(groupId, input.toUserId);
      sameContext(actor, creditor);
      if (!(await guardian().active(input.parentId, childId))) {
        throw new ExpenseError(403, 'ACTIVE_PARENT_REQUIRED');
      }
      const parents = await guardian().parents(childId);
      if (!parents.some(parent => parent.id === input.parentId)) {
        throw new ExpenseError(403, 'ACTIVE_PARENT_REQUIRED');
      }
      const result = await createParentRequest(database(), {
        groupId, childId, ...input, currency: actor.currency, key: requestKey,
        policyContext: actor, activeParentIds: parents.map(parent => parent.id),
      });
      return reply.header('Cache-Control', 'no-store').code(201).send(result);
    },
  );

  app.get<{ Params: { groupId: string } }>(
    '/v1/groups/:groupId/parent-payment-requests',
    async (request, reply) => {
      const childId = await caller(request);
      const groupId = normalizedId(request.params.groupId);
      const page = pagination(request);
      const actor = await authorize(groupId, childId);
      await enabled(actor);
      return reply.header('Cache-Control', 'no-store').send(
        await listParentRequests(database(), { childId, groupId, ...page }),
      );
    },
  );

  app.get('/v1/parent-payment-requests', async (request, reply) => {
    const parentId = await caller(request);
    const listed = await listParentRequests(database(), { parentId, ...pagination(request) });
    const links = new Map<string, Promise<boolean>>();
    const members = new Map<string, Promise<ExpenseMember>>();
    const items: ParentPaymentRequest[] = [];
    const membership = (groupId: string, userId: string) => {
      const cacheKey = groupId + ':' + userId;
      let result = members.get(cacheKey);
      if (!result) {
        result = authorize(groupId, userId);
        members.set(cacheKey, result);
      }
      return result;
    };
    for (const item of listed.items) {
      let link = links.get(item.childId);
      if (!link) {
        link = guardian().active(parentId, item.childId);
        links.set(item.childId, link);
      }
      if (!(await link)) continue;
      try {
        const child = await membership(item.groupId, item.childId);
        const creditor = await membership(item.groupId, item.toUserId);
        sameContext(child, creditor, item.currency);
        await enabled(child);
        items.push(item);
      } catch (error) {
        // Dependency failures remain errors, so they cannot look like an empty inbox.
        if (!(error instanceof ExpenseError) || ![403, 404, 409].includes(error.status)) throw error;
      }
    }
    return reply.header('Cache-Control', 'no-store').send({
      items, ...(listed.nextCursor ? { nextCursor: listed.nextCursor } : {}),
    });
  });

  app.post<{ Params: { requestId: string }; Body: unknown }>(
    '/v1/parent-payment-requests/:requestId/decision',
    async (request, reply) => {
      const parentId = await caller(request);
      const requestId = normalizedId(request.params.requestId);
      noQuery(request);
      const requestKey = key(request);
      const body = request.body as { decision?: unknown } | null;
      if (
        !body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).length !== 1 || !['approve', 'decline'].includes(String(body.decision)) ||
        typeof body.decision !== 'string'
      ) throw new ExpenseError(400, 'INVALID_PARENT_PAYMENT_DECISION');
      const decision = body.decision as 'approve' | 'decline';
      const item = await getParentRequest(database(), requestId, parentId);
      if (!item) throw new ExpenseError(404, 'PARENT_PAYMENT_REQUEST_NOT_FOUND');
      if (!(await guardian().active(parentId, item.childId))) {
        throw new ExpenseError(403, 'ACTIVE_PARENT_REQUIRED');
      }
      const child = await authorize(item.groupId, item.childId);
      const creditor = await authorize(item.groupId, item.toUserId);
      sameContext(child, creditor, item.currency);
      const parents = await guardian().parents(item.childId);
      if (!parents.some(parent => parent.id === parentId)) {
        throw new ExpenseError(403, 'ACTIVE_PARENT_REQUIRED');
      }
      return reply.header('Cache-Control', 'no-store').send(await decideParentRequest(database(), {
        id: requestId, parentId, decision, key: requestKey, requestId: request.id,
        policyContext: child, activeParentIds: parents.map(parent => parent.id),
      }));
    },
  );
}
