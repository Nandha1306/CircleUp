import type { FastifyInstance } from 'fastify';
import { installSnapshotValidators } from '../../../packages/server/policy-http.js';
import cors from '@fastify/cors';

import { createGroup, listGroups, getGroupById } from './repositories/group.repository.js';

import { checkDatabaseConnection, getPool } from './db.js';
import { memberExport } from './export.js';
import { startErasure } from '../../../packages/member-auth/erasure.js';
import { eraseMember } from './erasure.js';
import { actor, registerActions } from './actions.js';
import { registerAdminGroupRoutes } from './admin-groups.js';
import { identityClients } from './eligibility.js';
import type { OrganizationCatalog } from './organization-catalog.js';
import { messageReportRoutes } from './message-reports.js';
import { installMembers, memberMode } from '../../../packages/member-auth/requests.js';
import { producerEnabled } from '../../../packages/events/producer.js';

/** Body of the create-group request. */
interface CreateGroupBody {
  name: string;
  currency?: string;
}

/** URL parameters of a single-group request. */
interface GroupParams {
  groupId: string;
}

/** Register the Groups HTTP API. */
export function register(
  app: FastifyInstance,
  dependencies: { organizations?: OrganizationCatalog } = {},
) {
  installSnapshotValidators(app);
  const realMembers = memberMode();
  if (realMembers) installMembers(app);

  app.addHook('onRequest', async (request, reply) => {
    if (request.routeOptions.url === '/readyz') {
      try {
        await checkDatabaseConnection();
        if (producerEnabled()) await getPool().query('SELECT id FROM group_event_outbox LIMIT 0');
      } catch {
        return reply.code(503).send({ status: 'unavailable' });
      }
    }
  });

  // Enable deployed APIs only with real member verification; retain isolated local fixtures.
  if (
    !realMembers &&
    (process.env.CIRCLEUP_LOCAL !== '1' || process.env.NODE_ENV === 'production')
  ) {
    return;
  }

  app.register(cors, {
    origin: [
      'http://127.0.0.1:8085',
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      ...(process.env.MEMBER_WEB_ORIGIN ? [process.env.MEMBER_WEB_ORIGIN] : []),
    ],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    exposedHeaders: ['ETag'],
  });

  // Every non-admin /v1 request needs a caller.
  app.addHook('preHandler', async (request, reply) => {
    if (
      request.url.startsWith('/v1/') &&
      !request.url.startsWith('/v1/admin/') &&
      request.method !== 'OPTIONS' &&
      !actor(request)
    ) {
      return reply.code(401).send();
    }
  });

  const identity = identityClients(app);
  registerAdminGroupRoutes(app, {
    eligible: identity.eligible,
    names: identity.names,
    organizations: dependencies.organizations,
  });
  registerActions(app, identity);
  messageReportRoutes(app);
  startErasure(app, 'groups', member => eraseMember(getPool(), member.userId, member.email));

  // 1. Create Group
  app.post<{ Body: CreateGroupBody }>(
    '/v1/groups',
    {
      schema: {
        body: {
          type: 'object',
          required: ['name'],
          additionalProperties: false,
          properties: {
            name: {
              type: 'string',
              minLength: 1,
              maxLength: 100,
            },
            currency: {
              type: 'string',
              pattern: '^[A-Z]{3}$',
            },
          },
        },
      },
    },
    async (request, reply) => {
      const { name, currency = 'INR' } = request.body;

      if (!name.trim()) {
        return reply.code(400).send({
          message: 'Group name cannot be empty',
        });
      }

      // The account's own region decides which age and size rules the circle follows.
      const region = await identity.region(actor(request)!.id);
      const group = await createGroup(name.trim(), currency, actor(request)!.id, region);

      return reply.code(201).send(group);
    },
  );

  // 2. List Groups
  app.get('/v1/groups', async (request, reply) => {
    const groups = await listGroups(actor(request)!.id);

    return reply.code(200).send(groups);
  });

  // Download everything Groups stores about this signed-in member.
  app.get('/v1/groups/export', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');

    return reply.code(200).send(await memberExport(getPool(), actor(request)!.id));
  });

  // 3. Get Group by ID
  app.get<{ Params: GroupParams }>(
    '/v1/groups/:groupId',
    {
      schema: {
        params: {
          type: 'object',
          required: ['groupId'],
          properties: {
            groupId: {
              type: 'string',
              format: 'uuid',
            },
          },
        },
      },
    },
    async (request, reply) => {
      const { groupId } = request.params;

      const group = await getGroupById(groupId, actor(request)!.id);

      if (!group) {
        return reply.code(404).send({
          message: 'Group not found',
        });
      }

      return reply.code(200).send(group);
    },
  );
}
