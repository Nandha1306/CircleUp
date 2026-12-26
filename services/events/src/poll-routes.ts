import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { readFileSync } from 'node:fs';
import { Ajv } from 'ajv';
import formats from 'ajv-formats';
import { PollRepository, validPollTime, type PollInput, type PollVote } from './polls.js';

const schemas = JSON.parse(readFileSync('docs v2/openapi.json', 'utf8')).components.schemas;
const ajv = new Ajv();
const addFormats = formats as unknown as (instance: Ajv) => void;
addFormats(ajv);
const validInput = ajv.compile<PollInput>(schemas.PollInput);
const validVote = ajv.compile<PollVote>(schemas.PollVote);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const collection = '/v1/groups/:groupId/polls';
type Authorize = (request: FastifyRequest, closing?: boolean, closedRead?: boolean) =>
  Promise<{ groupId: string; userId: string; role: string; groupFeaturesAvailable: boolean }>;

function keyFor(request: FastifyRequest): string {
  const key = request.headers['idempotency-key'];
  if (typeof key !== 'string' || key.length < 16 || key.length > 512 || key.includes('\0')) throw Error('invalid_input');
  return key;
}

function pollFor(request: FastifyRequest): string {
  const { pollId } = request.params as { pollId: string };
  if (!uuid.test(pollId)) throw Error('invalid_input');
  return pollId.toLowerCase();
}

/** Add poll routes after the Events authentication and error handlers are installed. */
export function registerPolls(app: FastifyInstance, pool: Pool, authorize: Authorize) {
  const repository = new PollRepository(pool);

  app.post(collection, async (request, reply) => {
    const { groupId, userId } = await authorize(request);
    const key = keyFor(request);
    const input = request.body;
    if (!validInput(input) || !validPollTime(input.closesAt)) throw Error('invalid_input');
    const question = input.question.trim();
    const options = input.options.map(option => option.trim());
    const normalized = options.map(option => option.normalize('NFKC').toLowerCase());
    if (!question || question.includes('\0') || options.some(option => !option || option.includes('\0')) ||
        new Set(normalized).size !== options.length) throw Error('invalid_input');
    const result = await repository.create(groupId, userId, key, { question, options, closesAt: input.closesAt });
    return reply.code(201).send(result);
  });

  app.get(collection, async request => {
    const { groupId, userId, groupFeaturesAvailable } = await authorize(request, false, true);
    const query = request.query as Record<string, unknown>;
    const { limit = '25', cursor } = query;
    if (Object.keys(query).some(key => !['limit', 'cursor'].includes(key)) ||
        typeof limit !== 'string' || !/^(?:[1-9][0-9]?|100)$/.test(limit) ||
        (cursor !== undefined && typeof cursor !== 'string')) throw Error('invalid_input');
    return repository.list(groupId, userId, Number(limit), cursor, !groupFeaturesAvailable);
  });

  app.get(collection + '/:pollId', async request => {
    const { groupId, userId, groupFeaturesAvailable } = await authorize(request, false, true);
    return repository.get(groupId, pollFor(request), userId, !groupFeaturesAvailable);
  });

  app.post(collection + '/:pollId/close', async request => {
    const { groupId, userId, role } = await authorize(request, true);
    const pollId = pollFor(request);
    const key = keyFor(request);
    const body = request.body;
    if (Object.keys(request.query as object).length ||
        (body !== undefined && (body === null || typeof body !== 'object' ||
          Array.isArray(body) || Object.keys(body).length))) throw Error('invalid_input');
    return repository.close(groupId, pollId, userId, role, key);
  });

  app.put(collection + '/:pollId/vote', async request => {
    const { groupId, userId } = await authorize(request);
    const pollId = pollFor(request);
    const key = keyFor(request);
    if (!validVote(request.body) || !uuid.test(request.body.optionId)) throw Error('invalid_input');
    return repository.vote(groupId, pollId, userId, key, request.body.optionId.toLowerCase());
  });
}
