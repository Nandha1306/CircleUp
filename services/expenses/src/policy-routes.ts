import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import { requirePolicyAdmin } from '../../../packages/member-auth/requests.js';
import { MemberError } from '../../../packages/member-auth/server.js';
import { policyMatch, policyRead } from '../../../packages/server/policy-http.js';
import { ExpenseError } from './errors.js';
import { parseScope, parseUpdate, readPolicy, updatePolicy } from './policies.js';

/** Send any error as a problem+json body without leaking internal details. */
function failure(reply: FastifyReply, error: unknown) {
  const known = error instanceof ExpenseError || error instanceof MemberError;
  const status = known ? error.status : 503;

  return reply
    .code(status)
    .type('application/problem+json')
    .send({
      type: `urn:circleup:error:${status}`,
      status,
      code: known ? error.code : 'EXPENSES_UNAVAILABLE',
      title: 'Expense policy request rejected',
      requestId: reply.request.id,
    });
}

/** Authority comes only from verified, current admin sessions, including on retries and cache hits. */
export function expensePolicyRoutes(app: FastifyInstance, pool?: pg.Pool) {
  const path = '/v1/admin/policies/expenses';

  app.get(path, async (request, reply) => {
    try {
      const query = request.query as Record<string, unknown>;

      if (Object.keys(query).some(key => key !== 'scopeType' && key !== 'scopeId')) {
        throw new ExpenseError(400, 'INVALID_SCOPE');
      }

      const scope = parseScope({
        type: query.scopeType,
        ...(query.scopeId === undefined ? {} : { id: query.scopeId }),
      });

      requirePolicyAdmin(request, 'expenses', scope);
      if (!pool) throw new ExpenseError(503, 'EXPENSES_UNAVAILABLE');

      return policyRead(request, reply, await readPolicy(pool, scope));
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.put(path, async (request, reply) => {
    try {
      if (Object.keys(request.query as object).length) {
        throw new ExpenseError(400, 'INVALID_REQUEST');
      }

      const input = parseUpdate(request.body);
      const actor = requirePolicyAdmin(request, 'expenses', input.scope);
      const key = request.headers['idempotency-key'];

      if (typeof key !== 'string' || key.length < 16 || key.length > 512) {
        throw new ExpenseError(400, 'INVALID_IDEMPOTENCY_KEY');
      }

      let conditional: boolean;

      try {
        conditional = policyMatch(request, input.expectedVersion);
      } catch {
        throw new ExpenseError(412, 'STALE_VERSION');
      }

      if (!pool) throw new ExpenseError(503, 'EXPENSES_UNAVAILABLE');

      const view = await updatePolicy(pool, {
        actorId: actor.userId,
        key,
        input,
        requestId: request.id,
        conditional,
      });

      return reply.header('Cache-Control', 'no-store').send(view);
    } catch (error) {
      return failure(reply, error);
    }
  });
}
