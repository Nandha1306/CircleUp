import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type { EventMembership } from './membership.js';
import { installMembers, memberFor } from '../../../packages/member-auth/requests.js';
import { EventRepository, type EventInput } from './repository.js';
import { Ajv } from 'ajv';
import formats from 'ajv-formats';
import { readFileSync } from 'node:fs';

const ajv = new Ajv();
// Node16 types describe the CommonJS namespace. The runtime default is the plugin.
const addFormats = formats as unknown as (instance: Ajv) => void;
addFormats(ajv);
const schemas = JSON.parse(readFileSync('docs v2/openapi.json', 'utf8')).components.schemas;
const validEvent = ajv.compile<EventInput>(schemas.EventInput);
const validAnswer = ajv.compile<{ choice: 'yes' | 'no' | 'maybe' }>(schemas.Rsvp);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const collection = '/v1/groups/:groupId/events';
const item = collection + '/:eventId';
type Peer = Pick<EventMembership, 'membership' | 'ready'>;
type Params = { groupId: string; eventId: string };

export function readiness(pool: Pool, peer: Peer) {
  return async () => {
    await Promise.all([peer.ready(), pool.query('SELECT 1 FROM events, event_rsvps, event_idempotency LIMIT 0')]);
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

export function register(app: FastifyInstance, pool?: Pool, peer?: Peer) {
  // The inventory probe starts services without private adapters. Expose no data routes.
  if (!pool || !peer) {
    app.addHook('onRequest', async (request, reply) => {
      if (request.routeOptions.url === '/readyz') {
        return reply.code(503).send({ service: 'events', status: 'not_ready' });
      }
    });
    return;
  }
  app.addHook('onSend', async (_, reply, payload) => {
    reply.header('Cache-Control', 'private, no-store');
    return payload;
  });
  const membership = peer;
  const repository = new EventRepository(pool);
  installMembers(app, 'onRequest');

  app.setErrorHandler((error, request, reply) => {
    const known = new Map<string, [number, string]>([
      ['invalid_input', [400, 'INVALID_INPUT']],
      ['invalid_cursor', [400, 'INVALID_CURSOR']],
      ['denied', [403, 'ACCESS_DENIED']],
      ['unknown_group', [404, 'GROUP_NOT_FOUND']],
      ['not_found', [404, 'EVENT_NOT_FOUND']],
      ['conflict', [409, 'IDEMPOTENCY_CONFLICT']],
    ]);
    const badRequest = error instanceof Error && 'statusCode' in error &&
      typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500;
    const [status, code] = known.get(error instanceof Error ? error.message : '') ??
      (badRequest ? [400, 'INVALID_INPUT'] : [503, 'DEPENDENCY_UNAVAILABLE']);
    return reply.code(status).type('application/problem+json').send({
      type: 'urn:circleup:error:' + status, status, code, title: 'Event request failed', requestId: request.id,
    });
  });

  // Recheck before every operation, including retries of previously authorized writes.
  async function authorize(request: FastifyRequest) {
    const userId = memberFor(request)?.userId;
    if (!userId) throw Error('denied');
    const { groupId, eventId } = request.params as Params;
    if (!uuid.test(groupId) || (eventId !== undefined && !uuid.test(eventId))) throw Error('invalid_input');
    const member = await membership.membership(userId, groupId);
    if (!member.active || !member.groupFeaturesAvailable || !['owner', 'member'].includes(member.role)) {
      throw Error('denied');
    }
    return { userId, groupId: groupId.toLowerCase(), eventId };
  }

  app.post(collection, async (request, reply) => {
    const { groupId, userId } = await authorize(request);
    const key = request.headers['idempotency-key'];
    const input = request.body;
    if (typeof key !== 'string' || key.length < 16 || key.length > 512 ||
        !validEvent(input) || !input.title.trim() || !input.place.trim() ||
        input.title.includes('\0') || input.place.includes('\0') ||
        !validZone(input.timeZone) || !validStart(input.startsAt)) {
      throw Error('invalid_input');
    }
    const result = await repository.create(groupId, userId, key, input);
    return reply.code(201).send(result);
  });

  app.get(collection, async request => {
    const { groupId } = await authorize(request);
    const { limit = '25', cursor } = request.query as Record<string, string>;
    if (typeof limit !== 'string' || !/^(?:[1-9][0-9]?|100)$/.test(limit) ||
        (cursor !== undefined && (typeof cursor !== 'string' || !cursor))) throw Error('invalid_input');
    return repository.list(groupId, Number(limit), cursor);
  });

  app.get(item, async request => {
    const { groupId, eventId } = await authorize(request);
    return repository.get(groupId, eventId);
  });

  app.put(item + '/rsvp', async request => {
    const { groupId, eventId, userId } = await authorize(request);
    if (!validAnswer(request.body)) throw Error('invalid_input');
    return repository.rsvp(groupId, eventId, userId, request.body.choice);
  });
}
