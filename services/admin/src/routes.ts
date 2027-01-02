import type { FastifyInstance, FastifyRequest } from 'fastify';
import pg from 'pg';
import {
  installMembers,
  memberFor,
  memberMode,
  requirePolicyAdmin,
} from '../../../packages/member-auth/requests.js';
import { MemberError } from '../../../packages/member-auth/server.js';
import { startOrganizationRpc } from './organization-rpc.js';
import {
  listOrganizations,
  listPlaces,
  listRegions,
  saveOrganization,
  savePlace,
  saveRegion,
  suggestPlaces,
} from './catalog.js';
import {
  AdminError,
  createReport,
  decideReport,
  listAudit,
  listReports,
  type CheckReportTarget,
  reportTotals,
  retryKey,
} from './reports.js';
import { groupsReportTargets } from './report-targets.js';

/** What an admin may work on here. */
type Permission = 'reports' | 'places' | 'organizations';

/** Who is calling, replaceable in tests. */
export interface AdminDependencies {
  pool?: pg.Pool;
  member?(request: FastifyRequest): string | undefined;
  targetExists?: CheckReportTarget;
  admin?(request: FastifyRequest, permission: Permission): string;
}

/** Add the report and audit routes. */
export function register(app: FastifyInstance, dependencies: AdminDependencies = {}) {
  const connectionString = process.env.ADMIN_DATABASE_URL;

  const pool =
    dependencies.pool ??
    (connectionString
      ? new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 5000 })
      : undefined);

  // Only real logins are accepted; there is no local shortcut for an admin service.
  const configured = pool && (memberMode() || (dependencies.member && dependencies.admin));

  app.addHook('onRequest', async (request, reply) => {
    if (request.routeOptions.url !== '/readyz') return;

    try {
      if (!configured) throw new Error('Not configured');
      await pool.query('SELECT r.id FROM reports r, admin_audit a, places p, organizations o LIMIT 0');
    } catch {
      return reply.code(503).send({ service: 'admin', status: 'unavailable' });
    }
  });

  if (!configured) return;

  pool.on('error', () => app.log.warn('Admin database unavailable'));
  if (!dependencies.pool) app.addHook('onClose', () => pool.end());
  if (!dependencies.member) installMembers(app, 'onRequest');

  let organizationRpc: Awaited<ReturnType<typeof startOrganizationRpc>>;
  app.addHook('onReady', async () => {
    organizationRpc = await startOrganizationRpc(pool);
  });
  app.addHook('onClose', async () => organizationRpc?.server.forceShutdown());

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('Cache-Control', 'no-store');

    return payload;
  });

  app.setErrorHandler((error, request, reply) => {
    const known = error instanceof AdminError || error instanceof MemberError;
    const status =
      error instanceof MemberError
        ? error.status
        : (error as { statusCode?: number }).statusCode ?? 503;
    // Anything unexpected is reported as unavailable, without details.
    const safe = known || status < 500 ? status : 503;

    if (safe === 503) request.log.warn('Admin request could not be completed');

    return reply
      .code(safe)
      .type('application/problem+json')
      .send({
        type: `urn:circleup:error:${safe}`,
        status: safe,
        code: known ? error.code : safe === 503 ? 'DEPENDENCY_UNAVAILABLE' : 'INVALID_REQUEST',
        title: 'Admin request failed',
        requestId: request.id,
      });
  });

  /** The signed-in member, or a refusal. */
  function member(request: FastifyRequest): string {
    const id = dependencies.member ? dependencies.member(request) : memberFor(request)?.userId;
    if (!id) throw new AdminError(401, 'INVALID_SESSION');

    return id.toLowerCase();
  }

  /** An admin who holds this permission, or a refusal. */
  function admin(request: FastifyRequest, permission: Permission = 'reports'): string {
    return dependencies.admin
      ? dependencies.admin(request, permission)
      : requirePolicyAdmin(request, permission, { type: 'global' }).userId.toLowerCase();
  }

  const targetExists = dependencies.targetExists ?? groupsReportTargets(app);

  app.post('/v1/reports', async (request, reply) => {
    const key = retryKey(request.headers['idempotency-key']);

    return reply.code(201).send(await createReport(pool, member(request), key, request.body, targetExists));
  });

  app.get('/v1/admin/reports', async request => {
    admin(request);

    return listReports(pool, request.query);
  });

  app.get('/v1/admin/totals/reports', async request => {
    admin(request);

    return reportTotals(pool);
  });

  app.post<{ Params: { reportId: string } }>(
    '/v1/admin/reports/:reportId/resolve',
    async request => {
      const actor = admin(request);
      const key = retryKey(request.headers['idempotency-key']);

      return decideReport(pool, actor, request.params.reportId, key, request.body);
    },
  );

  // The position is in the body, so it never reaches an access log, and it is not stored.
  app.post('/v1/places/suggestions', async request => {
    member(request);

    return suggestPlaces(pool, request.body);
  });

  app.get('/v1/admin/places', async request => {
    admin(request, 'places');

    return listPlaces(pool);
  });

  app.post('/v1/admin/places', async (request, reply) =>
    reply.code(201).send(await savePlace(pool, admin(request, 'places'), request.body)),
  );

  app.put<{ Params: { placeId: string } }>('/v1/admin/places/:placeId', async request =>
    savePlace(pool, admin(request, 'places'), request.body, request.params.placeId),
  );

  app.get('/v1/admin/regions', async request => {
    admin(request, 'organizations');

    return listRegions(pool);
  });

  app.put<{ Params: { code: string } }>('/v1/admin/regions/:code', async request =>
    saveRegion(pool, admin(request, 'organizations'), request.params.code, request.body),
  );

  app.get('/v1/admin/organizations', async request => {
    admin(request, 'organizations');

    return listOrganizations(pool);
  });

  app.post('/v1/admin/organizations', async (request, reply) =>
    reply.code(201).send(await saveOrganization(pool, admin(request, 'organizations'), request.body)),
  );

  app.put<{ Params: { organizationId: string } }>(
    '/v1/admin/organizations/:organizationId',
    async request =>
      saveOrganization(pool, admin(request, 'organizations'), request.body, request.params.organizationId),
  );

  app.get('/v1/admin/audit', async request => {
    admin(request);

    return listAudit(pool, request.query);
  });
}
