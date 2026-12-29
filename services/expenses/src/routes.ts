import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import cors from '@fastify/cors';
import { installMembers, memberFor, memberMode } from '../../../packages/member-auth/requests.js';
import { checkExpenseDatabase, createExpensePool } from './db.js';
import { ExpenseError } from './errors.js';
import { createMembershipClient, type ExpenseMember, type SchoolExpenseContext } from './membership.js';
import {
  createExpense,
  deleteExpense,
  editExpense,
  expenseParticipantIds,
  listExpenses,
} from './repository.js';
import {
  confirmSettlement,
  closeSettlement,
  createSettlement,
  getBalances,
  listSettlements,
  parseReceivedSettlement,
  parseSettlement,
  receiveSettlement,
} from './settlements.js';
import { normalizedId, parseExpense } from './split.js';
import { expensePolicyRoutes } from './policy-routes.js';
import { memberExport } from './export.js';
import { startErasure } from '../../../packages/member-auth/erasure.js';
import { eraseMember } from './erasure.js';
import { parsePaymentReminder, requestPaymentReminder } from './payment-reminders.js';
import { createGuardianClient, type Parent } from './guardians.js';
import { parentPaymentRoutes } from './parent-payment-routes.js';
import { resolvePolicy } from './policies.js';

/** Parts that tests may replace; production builds its own. */
type Dependencies = {
  pool?: pg.Pool;
  membership?: (groupId: string, userId: string) => Promise<ExpenseMember>;
  membershipReady?: () => Promise<void>;
  schoolExpenseContext?: (groupId: string, userId: string) => Promise<SchoolExpenseContext>;
  guardians?: { active(guardianId: string, childId: string): Promise<boolean>; parents(childId: string): Promise<Parent[]>; ready?: () => Promise<void>; close?: () => void };
  // Explicit test seam. Production registration always installs member verification.
  authenticate?: (request: FastifyRequest) => string | undefined;
};

/** Send any error as a problem+json body without leaking internal details. */
function failure(reply: FastifyReply, error: unknown) {
  const status = error instanceof ExpenseError ? error.status : 503;
  const code = error instanceof ExpenseError ? error.code : 'EXPENSES_UNAVAILABLE';

  return reply
    .code(status)
    .type('application/problem+json')
    .send({
      type: `urn:circleup:error:${status}`,
      title: status === 503 ? 'Service unavailable' : 'Request rejected',
      status,
      code,
      requestId: reply.request.id,
    });
}

/** Allow only active members of a usable group with valid currency and policy details. */
function requireMember(member: ExpenseMember, requireFeature = true) {
  if (
    !member.active ||
    (requireFeature && !member.groupFeaturesAvailable) ||
    (member.role !== 1 && member.role !== 2)
  ) {
    throw new ExpenseError(403, 'GROUP_ACCESS_DENIED');
  }

  if (
    typeof member.currency !== 'string' ||
    member.currency.length !== 3 ||
    !/^[A-Z]{3}$/.test(member.currency)
  ) {
    throw new ExpenseError(503, 'GROUP_CURRENCY_UNAVAILABLE');
  }

  if (
    typeof member.region !== 'string' ||
    member.region.length !== 2 ||
    !/^[A-Z]{2}$/.test(member.region) ||
    (member.organizationId !== undefined &&
      (typeof member.organizationId !== 'string' ||
        member.organizationId.length !== 36 ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          member.organizationId,
        )))
  ) {
    throw new ExpenseError(503, 'GROUP_POLICY_CONTEXT_UNAVAILABLE');
  }
}

/** Register the expense, settlement and balance routes. */
export function register(app: FastifyInstance, dependencies: Dependencies = {}) {
  if (
    (dependencies.authenticate ||
      dependencies.pool ||
      dependencies.membership ||
      dependencies.schoolExpenseContext ||
      dependencies.membershipReady ||
      dependencies.guardians) &&
    process.env.NODE_ENV !== 'test'
  ) {
    throw new Error('Expense test dependencies are available only in tests');
  }

  // Without a member public key there is no way to trust a caller, so no routes are added.
  const verified = memberMode();
  if (verified && !dependencies.authenticate) installMembers(app);

  app.setErrorHandler((error, request, reply) => {
    const status = (error as { statusCode?: number } | null)?.statusCode;

    if (status && status >= 400 && status < 500) {
      return failure(reply, new ExpenseError(status, 'INVALID_REQUEST'));
    }

    return failure(reply, error);
  });

  const pool =
    dependencies.pool ?? (process.env.EXPENSES_DATABASE_URL ? createExpensePool() : undefined);

  app.addHook('onClose', async () => {
    if (!dependencies.pool) await pool?.end();
  });

  app.addHook('onRequest', async (request, reply) => {
    if (request.routeOptions.url === '/readyz') {
      try {
        if (!pool || (!verified && !dependencies.authenticate)) throw Error();
        await checkExpenseDatabase(pool);

        if (client) await client.ready();
        else if (dependencies.membershipReady) await dependencies.membershipReady();
        if (guardian?.ready) await guardian.ready();
      } catch {
        return failure(reply, new ExpenseError(503, 'EXPENSES_UNAVAILABLE'));
      }
    }
  });

  if (!verified && !dependencies.authenticate) return;
  expensePolicyRoutes(app, pool);
  const client = dependencies.membership ? undefined : createMembershipClient();
  const membership = dependencies.membership ?? client!.membership;
  let guardianClient: ReturnType<typeof createGuardianClient> | undefined;
  const guardian = dependencies.guardians;
  function guardianService() {
    if (guardian) return guardian;
    try {
      guardianClient ??= createGuardianClient();
      return guardianClient;
    } catch {
      throw new ExpenseError(503, 'GUARDIANSHIP_UNAVAILABLE');
    }
  }

  app.addHook('onClose', async () => client?.close());
  app.addHook('onClose', async () => guardianClient?.close());

  if (pool) startErasure(app, 'expenses', eraseMember);

  app.register(cors, {
    origin: [
      'http://127.0.0.1:8085',
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      ...(process.env.MEMBER_WEB_ORIGIN ? [process.env.MEMBER_WEB_ORIGIN] : []),
    ],
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  });

  /** The signed-in user's id, or a 401. */
  async function caller(request: FastifyRequest) {
    const actor = dependencies.authenticate
      ? dependencies.authenticate(request)
      : memberFor(request)?.userId;

    if (!actor) throw new ExpenseError(401, 'INVALID_SESSION');

    return normalizedId(actor);
  }

  /** Ask Groups whether this user may use this group's expenses. */
  async function authorize(groupId: string, userId: string) {
    const member = await membership(groupId, userId);

    requireMember(member);

    return { ...member, organizationId: member.organizationId?.toLowerCase() };
  }

  /** Require the header that makes a retried write safe. */
  function idempotencyKey(request: FastifyRequest) {
    const key = request.headers['idempotency-key'];

    if (typeof key !== 'string' || key.length < 16 || key.length > 512) {
      throw new ExpenseError(400, 'INVALID_IDEMPOTENCY_KEY');
    }

    return key;
  }

  /** Refuse unexpected query parameters. */
  function noQuery(request: FastifyRequest) {
    if (Object.keys(request.query as object).length) throw new ExpenseError(400, 'INVALID_REQUEST');
  }

  parentPaymentRoutes(app, {
    pool, caller, authorize, key: idempotencyKey, noQuery, guardian: guardianService,
  });

  // Download everything Expenses stores about this signed-in member.
  app.get('/v1/expenses/export', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');

    try {
      const actorId = await caller(request);

      if (!pool) throw new ExpenseError(503, 'EXPENSES_UNAVAILABLE');

      return reply.send(await memberExport(pool, actorId));
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.get<{ Params: { groupId: string } }>(
    '/v1/groups/:groupId/balances',
    async (request, reply) => {
      try {
        const actorId = await caller(request);
        const groupId = normalizedId(request.params.groupId);

        noQuery(request);
        const actor = await authorize(groupId, actorId);

        if (!pool) throw new ExpenseError(503, 'EXPENSES_UNAVAILABLE');
        const result = await getBalances(pool, groupId, actor.currency, actor);

        return reply.header('Cache-Control', 'no-store').send(result);
      } catch (error) {
        return failure(reply, error);
      }
    },
  );

  app.get<{ Params: { groupId: string }; Querystring: { limit?: string; cursor?: string } }>(
    '/v1/groups/:groupId/settlements',
    async (request, reply) => {
      try {
        const actorId = await caller(request);
        const groupId = normalizedId(request.params.groupId);
        const { limit = '25', cursor } = request.query;

        if (
          Object.keys(request.query).some(key => key !== 'limit' && key !== 'cursor') ||
          typeof limit !== 'string' ||
          !/^[1-9][0-9]*$/.test(limit) ||
          Number(limit) > 100 ||
          (cursor !== undefined && typeof cursor !== 'string')
        ) {
          throw new ExpenseError(400, 'INVALID_PAGINATION');
        }

        const actor = await authorize(groupId, actorId);

        if (!pool) throw new ExpenseError(503, 'EXPENSES_UNAVAILABLE');

        const result = await listSettlements(
          pool,
          groupId,
          actor.currency,
          Number(limit),
          cursor,
          actor,
        );

        return reply.header('Cache-Control', 'no-store').send(result);
      } catch (error) {
        return failure(reply, error);
      }
    },
  );

  app.post<{ Params: { groupId: string }; Body: unknown }>(
    '/v1/groups/:groupId/payment-reminders',
    async (request, reply) => {
      try {
        const senderId = await caller(request);
        const groupId = normalizedId(request.params.groupId);
        noQuery(request);
        const key = idempotencyKey(request);
        const recipientId = parsePaymentReminder(request.body);
        if (senderId === recipientId) throw new ExpenseError(400, 'SELF_PAYMENT_REMINDER');
        const actor = await authorize(groupId, senderId);
        const recipient = await authorize(groupId, recipientId);
        if (recipient.currency !== actor.currency) {
          throw new ExpenseError(503, 'GROUP_CURRENCY_UNAVAILABLE');
        }
        if (recipient.region !== actor.region || recipient.organizationId !== actor.organizationId) {
          throw new ExpenseError(503, 'GROUP_POLICY_CONTEXT_UNAVAILABLE');
        }
        if (!pool) throw new ExpenseError(503, 'EXPENSES_UNAVAILABLE');
        const result = await requestPaymentReminder(pool, {
          groupId, senderId, recipientId, key, currency: actor.currency,
          context: actor, requestId: request.id,
        });
        return reply.header('Cache-Control', 'no-store').code(201).send(result.reminder);
      } catch (error) {
        return failure(reply, error);
      }
    },
  );

  app.post<{ Params: { groupId: string }; Body: unknown }>(
    '/v1/groups/:groupId/settlements',
    async (request, reply) => {
      try {
        const actorId = await caller(request);
        const groupId = normalizedId(request.params.groupId);

        noQuery(request);
        const key = idempotencyKey(request);
        const input = parseSettlement(request.body);
        if (actorId === input.toUserId) throw new ExpenseError(400, 'SELF_SETTLEMENT');
        const actor = await authorize(groupId, actorId);
        const recipientMember = await membership(groupId, input.toUserId);
        const departedRecipient = !recipientMember.active;

        if (!departedRecipient) {
          const recipient = await authorize(groupId, input.toUserId);

          if (recipient.currency !== actor.currency) {
            throw new ExpenseError(503, 'GROUP_CURRENCY_UNAVAILABLE');
          }

          if (
            recipient.region !== actor.region ||
            recipient.organizationId !== actor.organizationId
          ) {
            throw new ExpenseError(503, 'GROUP_POLICY_CONTEXT_UNAVAILABLE');
          }
        }

        if (!pool) throw new ExpenseError(503, 'EXPENSES_UNAVAILABLE');

        const result = await createSettlement(pool, {
          requestId: request.id,
          groupId,
          actorId,
          key,
          input,
          currency: actor.currency,
          policyContext: actor,
          departedRecipient,
        });

        return reply.header('Cache-Control', 'no-store').code(201).send(result);
      } catch (error) {
        return failure(reply, error);
      }
    },
  );

  app.post<{ Params: { groupId: string }; Body: unknown }>(
    '/v1/groups/:groupId/settlements/received',
    async (request, reply) => {
      try {
        const actorId = await caller(request);
        const groupId = normalizedId(request.params.groupId);

        noQuery(request);
        const key = idempotencyKey(request);
        const input = parseReceivedSettlement(request.body);
        if (input.fromUserId === actorId) throw new ExpenseError(400, 'SELF_SETTLEMENT');

        const actor = await authorize(groupId, actorId);
        const payer = await membership(groupId, input.fromUserId);
        if (payer.active) throw new ExpenseError(409, 'SETTLEMENT_PAYER_ACTIVE');
        if (!pool) throw new ExpenseError(503, 'EXPENSES_UNAVAILABLE');

        const result = await receiveSettlement(pool, {
          requestId: request.id,
          groupId,
          actorId,
          key,
          input,
          currency: actor.currency,
          policyContext: actor,
        });

        return reply.header('Cache-Control', 'no-store').code(201).send(result);
      } catch (error) {
        return failure(reply, error);
      }
    },
  );

  app.post<{ Params: { groupId: string; settlementId: string }; Body: unknown }>(
    '/v1/groups/:groupId/settlements/:settlementId/confirm',
    async (request, reply) => {
      try {
        const actorId = await caller(request);
        const groupId = normalizedId(request.params.groupId);
        const settlementId = normalizedId(request.params.settlementId);

        noQuery(request);
        if (request.body !== undefined) throw new ExpenseError(400, 'INVALID_REQUEST');
        const key = idempotencyKey(request);
        const member = await membership(groupId, actorId);
        const actor = member.active ? await authorize(groupId, actorId) : undefined;

        if (!pool) throw new ExpenseError(503, 'EXPENSES_UNAVAILABLE');

        const result = await confirmSettlement(pool, {
          groupId,
          actorId,
          settlementId,
          key,
          ...(actor ? { currency: actor.currency } : {}),
          requestId: request.id,
          ...(actor ? { policyContext: actor } : {}),
          departedReceiver: !member.active,
        });

        return reply.header('Cache-Control', 'no-store').send(result);
      } catch (error) {
        return failure(reply, error);
      }
    },
  );

  for (const action of ['cancel', 'reject'] as const) {
    app.post<{ Params: { groupId: string; settlementId: string }; Body: unknown }>(
      `/v1/groups/:groupId/settlements/:settlementId/${action}`,
      async (request, reply) => {
        try {
          const actorId = await caller(request);
          const groupId = normalizedId(request.params.groupId);
          const settlementId = normalizedId(request.params.settlementId);

          noQuery(request);
          if (request.body !== undefined) throw new ExpenseError(400, 'INVALID_REQUEST');
          const actor = await authorize(groupId, actorId);
          if (!pool) throw new ExpenseError(503, 'EXPENSES_UNAVAILABLE');

          await closeSettlement(pool, {
            groupId,
            actorId,
            settlementId,
            action,
            currency: actor.currency,
            policyContext: actor,
            requestId: request.id,
          });

          return reply.header('Cache-Control', 'no-store').code(204).send();
        } catch (error) {
          return failure(reply, error);
        }
      },
    );
  }

  const path = '/v1/groups/:groupId/expenses';

  app.get<{ Params: { groupId: string } }>(
    path + '/availability',
    async (request, reply) => {
      try {
        const actorId = await caller(request);
        const groupId = normalizedId(request.params.groupId);
        noQuery(request);

        const member = await membership(groupId, actorId);
        requireMember(member, false);
        if (!pool) throw new ExpenseError(503, 'EXPENSES_UNAVAILABLE');

        const client = await pool.connect();

        try {
          await client.query('BEGIN');
          const policy = await resolvePolicy(client, {
            region: member.region,
            organizationId: member.organizationId?.toLowerCase(),
          });
          await client.query('COMMIT');

          return reply.header('Cache-Control', 'no-store').send({
            enabled: policy.enabled && member.groupFeaturesAvailable,
          });
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally {
          client.release();
        }
      } catch (error) {
        return failure(reply, error);
      }
    },
  );

  /** Require both the current group membership and Groups' current teacher decision. */
  async function schoolContext(groupId: string, actorId: string) {
    const actor = await authorize(groupId, actorId);
    const lookup = dependencies.schoolExpenseContext ?? client?.schoolExpenseContext;
    if (!lookup) throw new ExpenseError(503, 'SCHOOL_CONTEXT_UNAVAILABLE');
    const context = await lookup(groupId, actorId);
    if (context.authorized !== true) throw new ExpenseError(403, 'TEACHER_SPLIT_DENIED');
    if (!Array.isArray(context.students)) throw new ExpenseError(503, 'SCHOOL_CONTEXT_UNAVAILABLE');
    const seen = new Set<string>();
    for (const student of context.students) {
      if (
        !student || typeof student.userId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(student.userId) ||
        student.userId === actorId || seen.has(student.userId) ||
        typeof student.displayName !== 'string' || !student.displayName
      ) throw new ExpenseError(503, 'SCHOOL_CONTEXT_UNAVAILABLE');
      seen.add(student.userId);
    }
    return { actor, students: context.students, studentIds: seen };
  }

  app.get<{ Params: { groupId: string } }>(
    '/v1/groups/:groupId/teacher-splits/context',
    async (request, reply) => {
      try {
        const actorId = await caller(request);
        const groupId = normalizedId(request.params.groupId);
        noQuery(request);
        const { actor, students } = await schoolContext(groupId, actorId);
        return reply.header('Cache-Control', 'no-store').send({ currency: actor.currency, students });
      } catch (error) {
        return failure(reply, error);
      }
    },
  );

  app.post<{ Params: { groupId: string }; Body: unknown }>(
    '/v1/groups/:groupId/teacher-splits',
    async (request, reply) => {
      try {
        const actorId = await caller(request);
        const groupId = normalizedId(request.params.groupId);
        noQuery(request);
        const key = idempotencyKey(request);
        const { input, shares } = parseExpense(request.body);
        if (input.split.mode === 'percent') throw new ExpenseError(400, 'INVALID_SPLIT_MODE');
        // Recheck even when the key may already have been used.
        const { actor, studentIds } = await schoolContext(groupId, actorId);
        if (shares.some(share => !studentIds.has(share.userId))) {
          throw new ExpenseError(403, 'TEACHER_SPLIT_STUDENT_DENIED');
        }
        if (input.payerId !== actorId) {
          const payer = await authorize(groupId, input.payerId);
          if (
            payer.currency !== actor.currency || payer.region !== actor.region ||
            payer.organizationId !== actor.organizationId
          ) throw new ExpenseError(503, 'GROUP_POLICY_CONTEXT_UNAVAILABLE');
        }
        if (!pool) throw new ExpenseError(503, 'EXPENSES_UNAVAILABLE');
        const expense = await createExpense(pool, {
          groupId, actorId, key, input, shares, currency: actor.currency,
          requestId: request.id, policyContext: actor, operation: 'teacher-split',
        });
        return reply.header('Cache-Control', 'no-store').code(201).send(expense);
      } catch (error) {
        return failure(reply, error);
      }
    },
  );

  app.post<{ Params: { groupId: string }; Body: unknown }>(path, async (request, reply) => {
    try {
      const actorId = await caller(request);
      const groupId = normalizedId(request.params.groupId);
      const key = idempotencyKey(request);
      const { input, shares } = parseExpense(request.body);
      const actor = await authorize(groupId, actorId);

      // Everyone named on the expense must be a member, not only the caller.
      const participants = [
        ...new Set([input.payerId, ...shares.map(share => share.userId)]),
      ].filter(id => id !== actorId);

      // Bound parallel RPCs while checking every participant, including zero shares.
      for (let offset = 0; offset < participants.length; offset += 16) {
        const members = await Promise.all(
          participants.slice(offset, offset + 16).map(id => authorize(groupId, id)),
        );

        if (members.some(member => member.currency !== actor.currency)) {
          throw new ExpenseError(503, 'GROUP_CURRENCY_UNAVAILABLE');
        }

        if (
          members.some(
            member =>
              member.region !== actor.region || member.organizationId !== actor.organizationId,
          )
        ) {
          throw new ExpenseError(503, 'GROUP_POLICY_CONTEXT_UNAVAILABLE');
        }
      }

      if (!pool) throw new ExpenseError(503, 'EXPENSES_UNAVAILABLE');

      const expense = await createExpense(pool, {
        groupId,
        actorId,
        key,
        input,
        shares,
        currency: actor.currency,
        requestId: request.id,
        policyContext: actor,
      });

      return reply.header('Cache-Control', 'no-store').code(201).send(expense);
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.get<{ Params: { groupId: string }; Querystring: { limit?: string; cursor?: string } }>(
    path,
    async (request, reply) => {
      try {
        const actorId = await caller(request);
        const groupId = normalizedId(request.params.groupId);
        const { limit = '25', cursor } = request.query;

        if (
          Object.keys(request.query).some(key => key !== 'limit' && key !== 'cursor') ||
          typeof limit !== 'string' ||
          !/^[1-9][0-9]*$/.test(limit) ||
          Number(limit) > 100 ||
          (cursor !== undefined && typeof cursor !== 'string')
        ) {
          throw new ExpenseError(400, 'INVALID_PAGINATION');
        }

        const actor = await authorize(groupId, actorId);

        if (!pool) throw new ExpenseError(503, 'EXPENSES_UNAVAILABLE');
        const result = await listExpenses(pool, groupId, Number(limit), cursor, actor);

        return reply.header('Cache-Control', 'no-store').send(result);
      } catch (error) {
        return failure(reply, error);
      }
    },
  );

  app.put<{ Params: { groupId: string; expenseId: string }; Body: unknown }>(
    path + '/:expenseId',
    async (request, reply) => {
      try {
        const actorId = await caller(request);
        const groupId = normalizedId(request.params.groupId);
        const expenseId = normalizedId(request.params.expenseId);

        noQuery(request);
        const key = idempotencyKey(request);
        const { input, shares } = parseExpense(request.body);
        const actor = await authorize(groupId, actorId);
        if (!pool) throw new ExpenseError(503, 'EXPENSES_UNAVAILABLE');

        const existingParticipants = await expenseParticipantIds(pool, groupId, expenseId);

        const participants = [
          ...new Set([
            ...existingParticipants,
            input.payerId,
            ...shares.map(share => share.userId),
          ]),
        ].filter(id => id !== actorId);
        const departedUserIds: string[] = [];

        for (let offset = 0; offset < participants.length; offset += 16) {
          const members = await Promise.all(
            participants.slice(offset, offset + 16).map(async id => {
              const member = await membership(groupId, id);

              if (!member.active) {
                departedUserIds.push(id);
                return undefined;
              }

              requireMember(member);
              return { ...member, organizationId: member.organizationId?.toLowerCase() };
            }),
          );

          if (members.some(member => member && member.currency !== actor.currency)) {
            throw new ExpenseError(503, 'GROUP_CURRENCY_UNAVAILABLE');
          }

          if (
            members.some(
              member =>
                member &&
                (member.region !== actor.region ||
                  member.organizationId !== actor.organizationId),
            )
          ) {
            throw new ExpenseError(503, 'GROUP_POLICY_CONTEXT_UNAVAILABLE');
          }
        }

        const expense = await editExpense(pool, {
          requestId: request.id,
          groupId,
          expenseId,
          actorId,
          role: actor.role,
          key,
          input,
          shares,
          currency: actor.currency,
          policyContext: actor,
          departedUserIds,
        });

        return reply.header('Cache-Control', 'no-store').send(expense);
      } catch (error) {
        return failure(reply, error);
      }
    },
  );

  app.delete<{ Params: { groupId: string; expenseId: string }; Body: unknown }>(
    path + '/:expenseId',
    async (request, reply) => {
      try {
        const actorId = await caller(request);
        const groupId = normalizedId(request.params.groupId);
        const expenseId = normalizedId(request.params.expenseId);

        noQuery(request);
        if (request.body !== undefined) throw new ExpenseError(400, 'INVALID_REQUEST');
        const key = idempotencyKey(request);
        const actor = await authorize(groupId, actorId);

        if (!pool) throw new ExpenseError(503, 'EXPENSES_UNAVAILABLE');

        const expense = await deleteExpense(pool, {
          requestId: request.id,
          groupId,
          expenseId,
          actorId,
          role: actor.role,
          key,
          currency: actor.currency,
          policyContext: actor,
        });

        return reply.header('Cache-Control', 'no-store').send(expense);
      } catch (error) {
        return failure(reply, error);
      }
    },
  );
}
