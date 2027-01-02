import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { EventMembership } from './membership.js';
import { registerPolls } from './poll-routes.js';
import { eventsEnabled } from './policies.js';
import { registerPolicies } from './policies.js';
import type { EventCalls } from './calls.js';
import { installMembers, memberFor } from '../../../packages/member-auth/requests.js';
import {
  canManageEvent,
  EventRepository,
  type Event,
  type EventActor,
  type EventInput,
  type EventUpdate,
} from './repository.js';
import { memberExport } from './export.js';
import { MemberError } from '../../../packages/member-auth/server.js';
import { startErasure } from '../../../packages/member-auth/erasure.js';
import { eraseMember } from './erasure.js';
import { Ajv } from 'ajv';
import formats from 'ajv-formats';
import { readFileSync } from 'node:fs';

const ajv = new Ajv();
// Node16 types describe the CommonJS namespace. The runtime default is the plugin.
const addFormats = formats as unknown as (instance: Ajv) => void;
addFormats(ajv);
const schemas = JSON.parse(readFileSync('docs v2/openapi.json', 'utf8')).components.schemas;
const validEvent = ajv.compile<EventInput>(schemas.EventInput);
const validUpdate = ajv.compile<EventUpdate>(schemas.EventUpdate);
const validAnswer = ajv.compile<{ choice: 'yes' | 'no' | 'maybe' }>(schemas.Rsvp);
const validCall = ajv.compile<{ mode: 'audio' | 'video' }>(schemas.CallInput);
const validAnnounce = ajv.compile<{ action: 'call' | 'notify' }>(schemas.Announce);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const collection = '/v1/groups/:groupId/events';
const item = collection + '/:eventId';
type Peer = Pick<EventMembership, 'membership' | 'ready'>;
type CallsPeer = Pick<EventCalls, 'start'>;
type Params = { groupId: string; eventId: string };

export function readiness(pool: Pool, peer: Peer) {
  return async () => {
    await Promise.all([peer.ready(), pool.query('SELECT events.source_poll_id, events.version, events.cancelled_at FROM events, event_rsvps, event_idempotency, event_change_idempotency, events_policy, event_announce_idempotency, event_announce_outbox, event_reminder_schedule, group_polls, group_poll_options, group_poll_votes, group_poll_receipts, event_event_outbox, poll_closure_deployment, events_policy_receipts LIMIT 0')]);
  };
}

// Keep the UTC year representable by both PostgreSQL and the four-digit page cursor.
function validStart(value: string) {
  const year = new Date(value).getUTCFullYear();
  return year >= 1 && year <= 9999;
}

function validZone(zone: string) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch { return false; }
}

/** Rules the JSON schema cannot express, shared by creating and editing. */
function validDetails(input: EventInput | EventUpdate) {
  return Boolean(input.title.trim()) && Boolean(input.place.trim()) &&
    !input.title.includes('\0') && !input.place.includes('\0') &&
    validZone(input.timeZone) && validStart(input.startsAt);
}

/** Add whether this member may edit or cancel the event, so a client need not know the rule. */
function view(event: Event, actor: EventActor) {
  return { ...event, canManage: canManageEvent(event.organizerId, actor) };
}

/** Register the authenticated Events API and optional private Calls integration. */
export function register(
  app: FastifyInstance,
  pool?: Pool,
  peer?: Peer,
  calls?: CallsPeer,
) {
  // The inventory probe starts services without private adapters. Expose no data routes.
  if (!pool || !peer) {
    app.addHook('onRequest', async (request, reply) => {
      if (request.routeOptions.url === '/readyz') {
        return reply.code(503).send({ service: 'events', status: 'not_ready' });
      }
    });
    return;
  }
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header(
      'Cache-Control',
      request.url.split('?')[0] === '/v1/events/export' ? 'no-store' : 'private, no-store',
    );
    return payload;
  });
  const membership = peer;
  const repository = new EventRepository(pool);
  installMembers(app, 'onRequest');
  startErasure(app, 'events', member => eraseMember(pool, member.userId));

  app.setErrorHandler((error, request, reply) => {
    const known = new Map<string, [number, string]>([
      ['invalid_input', [400, 'INVALID_INPUT']],
      ['invalid_cursor', [400, 'INVALID_CURSOR']],
      ['denied', [403, 'ACCESS_DENIED']],
      ['unknown_group', [404, 'GROUP_NOT_FOUND']],
      ['not_found', [404, 'EVENT_NOT_FOUND']],
      ['not_event_manager', [403, 'EVENT_MANAGER_REQUIRED']],
      ['event_cancelled', [409, 'EVENT_CANCELLED']],
      ['conflict', [409, 'IDEMPOTENCY_CONFLICT']],
      ['poll_not_found', [404, 'POLL_NOT_FOUND']],
      ['poll_option_not_found', [404, 'POLL_OPTION_NOT_FOUND']],
      ['poll_expired', [409, 'POLL_EXPIRED']],
      ['poll_winner_required', [409, 'POLL_WINNER_REQUIRED']],
      ['poll_event_exists', [409, 'POLL_EVENT_EXISTS']],
      ['poll_conflict', [409, 'IDEMPOTENCY_CONFLICT']],
      ['call_already_active', [409, 'CALL_ALREADY_ACTIVE']],
      ['idempotency_conflict', [409, 'IDEMPOTENCY_CONFLICT']],
      ['policy_disabled', [403, 'FEATURE_DISABLED']],
      ['version_conflict', [409, 'VERSION_CONFLICT']],
      ['precondition_failed', [412, 'VERSION_CONFLICT']],
      ['policy_version_not_found', [404, 'POLICY_VERSION_NOT_FOUND']],
      ['rate_limited', [429, 'RATE_LIMITED']],
    ]);
    const badRequest = error instanceof Error && 'statusCode' in error &&
      typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500;
    const [status, code] = error instanceof MemberError ? [error.status, error.code] : known.get(error instanceof Error ? error.message : '') ??
      (badRequest ? [400, 'INVALID_INPUT'] : [503, 'DEPENDENCY_UNAVAILABLE']);
    return reply.code(status).type('application/problem+json').send({
      type: 'urn:circleup:error:' + status, status, code, title: 'Event request failed', requestId: request.id,
    });
  });

  // Recheck before every operation, including retries of previously authorized writes.
  async function authorize(request: FastifyRequest, closing = false, closedRead = false) {
    const userId = memberFor(request)?.userId;
    if (!userId) throw Error('denied');
    const { groupId, eventId } = request.params as Params;
    if (!uuid.test(groupId) || (eventId !== undefined && !uuid.test(eventId))) throw Error('invalid_input');
    const member = await membership.membership(userId, groupId);
    if (
      !member.active ||
      (!closing && !closedRead && !member.groupFeaturesAvailable) ||
      !['owner', 'member'].includes(member.role)
    ) {
      throw Error('denied');
    }
    return {
      userId,
      groupId: groupId.toLowerCase(),
      eventId,
      role: member.role,
      region: member.region,
      organizationId: member.organizationId,
      groupFeaturesAvailable: member.groupFeaturesAvailable,
    };
  }

  registerPolls(app, pool, authorize);
  registerPolicies(app, pool);

  app.get(collection + '/availability', async request => {
    const { region, organizationId, groupFeaturesAvailable } = await authorize(request, false, true);

    return {
      enabled: groupFeaturesAvailable && await eventsEnabled(pool, region, organizationId),
    };
  });

  app.get(item + '/rsvps', async request => {
    const { groupId, eventId } = await authorize(request);

    return { items: await repository.rsvps(groupId, eventId) };
  });

  // Download everything Events stores about this signed-in member.
  app.get('/v1/events/export', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const userId = memberFor(request)?.userId;

    if (!userId) {
      return reply.code(401).type('application/problem+json').send({
        type: 'urn:circleup:error:401',
        status: 401,
        code: 'INVALID_SESSION',
        title: 'Member authentication required',
        requestId: request.id,
      });
    }

    return memberExport(pool, userId);
  });

  app.post(collection, async (request, reply) => {
    const { groupId, userId, role, region, organizationId } = await authorize(request);
    const key = request.headers['idempotency-key'];
    const input = request.body;
    if (typeof key !== 'string' || key.length < 16 || key.length > 512 ||
        !validEvent(input) || !validDetails(input) ||
        (input.sourcePollId !== undefined && !uuid.test(input.sourcePollId))) {
      throw Error('invalid_input');
    }
    const result = await repository.create(groupId, userId, key, input, { region, organizationId });
    return reply.code(201).send(view(result, { userId, role }));
  });

  app.get(collection, async request => {
    const { groupId, userId, role } = await authorize(request);
    const { limit = '25', cursor, period = 'upcoming' } = request.query as Record<string, string>;
    if (typeof limit !== 'string' || !/^(?:[1-9][0-9]?|100)$/.test(limit) ||
        (cursor !== undefined && (typeof cursor !== 'string' || !cursor)) ||
        (period !== 'upcoming' && period !== 'past')) throw Error('invalid_input');
    const page = await repository.list(groupId, Number(limit), cursor, period);

    return { ...page, items: page.items.map(event => view(event, { userId, role })) };
  });

  app.get(item, async request => {
    const { groupId, eventId, userId, role } = await authorize(request);
    return view(await repository.get(groupId, eventId), { userId, role });
  });

  /** Replace the event's details; the body names the version the member was looking at. */
  app.put(item, async request => {
    const { groupId, eventId, userId, role, region, organizationId } = await authorize(request);
    const key = request.headers['idempotency-key'];
    const input = request.body;

    if (typeof key !== 'string' || key.length < 16 || key.length > 512 ||
        !validUpdate(input) || !validDetails(input)) {
      throw Error('invalid_input');
    }

    const actor: EventActor = { userId, role };
    const event = await repository.update(groupId, eventId, actor, key, input, {
      region,
      organizationId,
    });

    return view(event, actor);
  });

  /** Cancel the event. This stays possible while an admin has turned events off. */
  app.post(item + '/cancel', async request => {
    const { groupId, eventId, userId, role } = await authorize(request);
    const key = request.headers['idempotency-key'];

    if (typeof key !== 'string' || key.length < 16 || key.length > 512) {
      throw Error('invalid_input');
    }

    const actor: EventActor = { userId, role };

    return view(await repository.cancel(groupId, eventId, actor, key), actor);
  });

  /** Start a call for an event that belongs to this group, as the signed-in member. */
  app.post(item + '/call', async (request, reply) => {
    const { groupId, eventId, userId } = await authorize(request);
    const key = request.headers['idempotency-key'];
    const input = request.body;

    if (typeof key !== 'string' || key.length < 16 || key.length > 512 ||
        !validCall(input)) {
      throw Error('invalid_input');
    }

    // Calls does not store events, so Events verifies this pair before crossing the service boundary.
    const event = await repository.get(groupId, eventId);
    if (event.cancelledAt) throw Error('event_cancelled');

    if (!calls) throw Error('calls_unavailable');

    const call = await calls.start({
      groupId,
      eventId,
      actorId: userId,
      idempotencyKey: key,
      video: input.mode === 'video',
    });

    return reply.code(201).send(call);
  });

  app.put(item + '/rsvp', async request => {
    const { groupId, eventId, userId, role } = await authorize(request);
    if (!validAnswer(request.body)) throw Error('invalid_input');
    const event = await repository.rsvp(groupId, eventId, userId, request.body.choice);

    return view(event, { userId, role });
  });

  app.post(item + '/announce', async (request, reply) => {
    const { groupId, eventId, userId, region, organizationId } = await authorize(request);
    const key = request.headers['idempotency-key'];
    if (typeof key !== 'string' || key.length < 16 || key.length > 512 ||
        !validAnnounce(request.body) || request.body.action !== 'notify') throw Error('invalid_input');
    const result = await repository.announce(groupId, eventId, userId, key, region, organizationId);
    return reply.code(202).send(result);
  });
}
