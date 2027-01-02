import type { FastifyInstance, FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import pg from 'pg';
import { installMembers, memberFor, memberMode } from '../../../packages/member-auth/requests.js';
import {
  activeCall,
  declineCall,
  endCall,
  joinCall,
  leaveCall,
  startCall,
  type Actor,
} from './calls.js';
import { controlConfig, eventCallStarter, startControl } from './control.js';
import { fail } from './errors.js';
import { liveKit, liveKitConfig, type LiveKit } from './livekit.js';
import { groupsMembership, requireMember, type Membership } from './membership.js';
import { callPolicyRoutes } from './policies.js';
import { callTotalsRoute } from './totals.js';
import { sweep } from './sweeper.js';
import { webhookPath, webhookRoute } from './webhooks.js';
import { memberExport } from './export.js';
import { startErasure } from '../../../packages/member-auth/erasure.js';
import { eraseMember } from './erasure.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Parts that tests may replace. */
export interface CallsDependencies {
  liveKit?: LiveKit;
  membership?: Membership;
  sweepMs?: number;
}

/** Read the user id only from a verified token; local-N identities exist only in local mode. */
function userOf(request: FastifyRequest): string {
  if (memberMode()) return memberFor(request)?.userId ?? fail(401, 'INVALID_SESSION');

  const digit = /^Bearer local-([1-9])$/.exec(request.headers.authorization ?? '')?.[1];

  return digit
    ? 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replaceAll('x', digit)
    : fail(401, 'INVALID_SESSION');
}

/** Read and validate the retry key header. */
function retryKey(request: FastifyRequest): string {
  const key = request.headers['idempotency-key'];

  if (typeof key !== 'string' || key.length < 16 || key.length > 512) {
    return fail(400, 'INVALID_RETRY_KEY');
  }

  return key;
}

/** Wire the Calls routes, their dependencies and the background sweeper. */
export function register(app: FastifyInstance, dependencies: CallsDependencies = {}) {
  const realMembers = memberMode();

  // Without a real verifier the service exposes nothing outside local development.
  if (!realMembers && (process.env.CIRCLEUP_LOCAL !== '1' || process.env.NODE_ENV === 'production')) {
    return;
  }

  const connectionString = process.env.CALLS_DATABASE_URL;

  // server.ts refuses to start without a database; a bare app only reports "not ready".
  if (!connectionString) {
    app.addHook('onRequest', async (request, reply) => {
      if (request.routeOptions.url === '/readyz') {
        return reply.code(503).send({ service: 'calls', status: 'unavailable' });
      }
    });

    return;
  }

  const rooms = dependencies.liveKit ?? liveKit(liveKitConfig());
  const membership = dependencies.membership ?? groupsMembership();
  const control = controlConfig();
  const pool = new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 5000 });

  pool.on('error', () => app.log.warn('Calls database unavailable'));

  // LiveKit is not a member: the webhook route checks LiveKit's own signature.
  if (realMembers) installMembers(app, 'preHandler', [webhookPath]);

  app.register(cors, {
    origin: [
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      ...(process.env.MEMBER_WEB_ORIGIN ? [process.env.MEMBER_WEB_ORIGIN] : []),
    ],
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    exposedHeaders: ['ETag'],
  });

  app.addHook('onRequest', async (request, reply) => {
    if (request.routeOptions.url !== '/readyz') return;

    try {
      await pool.query('SELECT id FROM calls LIMIT 0');
      await pool.query('SELECT callee_id FROM calls LIMIT 0');
      await pool.query('SELECT id FROM call_event_outbox LIMIT 0');
      await pool.query('SELECT call_id FROM call_declines LIMIT 0');
    } catch {
      return reply.code(503).send({ service: 'calls', status: 'not_ready' });
    }
  });

  app.setErrorHandler((error, request, reply) => {
    const { statusCode, code } = error as { statusCode?: number; code?: string };
    // Anything unexpected (database, network) is reported as unavailable without details.
    const status = statusCode && statusCode >= 400 && statusCode < 500 ? statusCode : 503;

    if (status === 503) request.log.warn('Calls request could not be completed');

    return reply
      .code(status)
      .type('application/problem+json')
      .send({
        type: `urn:circleup:error:${status}`,
        status,
        code: status === 503 ? 'DEPENDENCY_UNAVAILABLE' : code ?? 'INVALID_REQUEST',
        title: 'Call request failed',
        requestId: request.id,
      });
  });

  let controlServer: Awaited<ReturnType<typeof startControl>> | undefined;

  // Share this service's database, LiveKit and Groups connections with the private listener.
  app.addHook('onReady', async () => {
    if (control) {
      controlServer = await startControl(eventCallStarter(pool, rooms, membership), control);
    }
  });

  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  const sweepMs = dependencies.sweepMs ?? 5000;

  app.addHook('onReady', async () => {
    if (!sweepMs) return;

    timer = setInterval(() => {
      // Skip a tick while the previous pass is still working.
      running ??= sweep(pool, rooms, membership)
        .catch(() => app.log.warn('Call sweeper will retry'))
        .finally(() => {
          running = undefined;
        });
    }, sweepMs);

    timer.unref();
  });

  app.addHook('onClose', async () => {
    controlServer?.close();
    clearInterval(timer);
    await running;
    membership.close();
    await pool.end();
  });

  // Registered after the pool's close hook, so it finishes before the pool closes.
  startErasure(app, 'calls', member => eraseMember(pool, member.userId));

  /** Validate the path ids, then confirm membership with Groups before any call work. */
  async function member(request: FastifyRequest, needsFeatures: boolean) {
    const userId = userOf(request);
    const { groupId, callId } = request.params as { groupId: string; callId?: string };

    if (!uuid.test(groupId) || (callId !== undefined && !uuid.test(callId))) {
      return fail(400, 'INVALID_ID');
    }

    const actor: Actor = {
      userId,
      member: await requireMember(membership, groupId.toLowerCase(), userId, needsFeatures),
    };

    return { actor, groupId: groupId.toLowerCase(), callId: callId?.toLowerCase() as string };
  }

  const base = '/v1/groups/:groupId/calls';

  app.get(base + '/availability', async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { actor } = await member(request, false);
    const { rows } = await pool.query<{ settings: { enabled: boolean } }>(
      'SELECT settings FROM call_effective_policy($1,$2)',
      [actor.member.region, actor.member.organizationId ?? null],
    );

    return { enabled: actor.member.groupFeaturesAvailable && rows[0]?.settings.enabled === true };
  });

  app.post(base, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { actor, groupId } = await member(request, true);
    const body = request.body as { mode?: unknown; calleeId?: unknown } | undefined;

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return fail(400, 'INVALID_REQUEST');
    }

    const keys = Object.keys(body);

    if (
      keys.some(key => key !== 'mode' && key !== 'calleeId') ||
      (body.mode !== 'audio' && body.mode !== 'video')
    ) {
      return fail(400, 'INVALID_REQUEST');
    }

    let calleeId: string | undefined;

    if (body.calleeId !== undefined) {
      if (typeof body.calleeId !== 'string' || !uuid.test(body.calleeId)) {
        return fail(400, 'INVALID_REQUEST');
      }

      calleeId = body.calleeId.toLowerCase();

      if (calleeId === actor.userId.toLowerCase()) {
        return fail(400, 'INVALID_REQUEST');
      }

      const target = await membership.check(groupId, calleeId, actor.userId.toLowerCase());

      if (!target.active) return fail(404, 'UNKNOWN_MEMBER');
      // The same answer in both directions, so nobody learns who blocked whom.
      if (target.blocksOther || target.blockedByOther) return fail(409, 'CALL_UNAVAILABLE');
    }

    const call = await startCall(pool, rooms, actor, {
      groupId,
      mode: body.mode,
      calleeId,
      key: retryKey(request),
      requestId: request.id,
    });

    return reply.code(201).send(call);
  });

  app.get(base + '/active', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { actor, groupId } = await member(request, true);

    return activeCall(pool, groupId, actor.userId);
  });

  app.post(base + '/:callId/join', async (request, reply) => {
    // The response holds a room token, which no cache may keep.
    reply.header('Cache-Control', 'no-store');
    const { actor, groupId, callId } = await member(request, true);

    return joinCall(pool, rooms, actor, {
      groupId,
      callId,
      key: retryKey(request),
      requestId: request.id,
    });
  });

  app.post(base + '/:callId/decline', async (request, reply) => {
    const { actor, groupId, callId } = await member(request, false);

    await declineCall(pool, rooms, actor, { groupId, callId, requestId: request.id });

    return reply.code(204).send();
  });

  app.delete(base + '/:callId/participation', async (request, reply) => {
    const { actor, groupId, callId } = await member(request, false);

    await leaveCall(pool, rooms, actor, { groupId, callId, requestId: request.id });

    return reply.code(204).send();
  });

  app.delete(base + '/:callId', async (request, reply) => {
    const { actor, groupId, callId } = await member(request, false);

    await endCall(pool, rooms, actor, { groupId, callId, requestId: request.id });

    return reply.code(204).send();
  });

  // Download calls this signed-in member started, joined, declined or received one-to-one.
  app.get('/v1/calls/export', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const userId = userOf(request);

    return memberExport(pool, userId);
  });

  callPolicyRoutes(app, pool);
  callTotalsRoute(app, pool);
  webhookRoute(app, pool, rooms);
}
