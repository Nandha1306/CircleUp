import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';

/** Run after owner handlers have authenticated and authorized the current snapshot. */
export function installSnapshotValidators(app: FastifyInstance): void {
  app.addHook('onSend', async (request, reply, payload) => {
    if (
      request.method !== 'GET' ||
      reply.statusCode !== 200 ||
      request.url.split('?')[0] === '/v1/groups/export' ||
      !/^\/v1\/groups(?:\/|\?|$)/.test(request.url) ||
      !String(reply.getHeader('content-type')).startsWith('application/json') ||
      typeof payload !== 'string'
    ) {
      return payload;
    }

    const tag = `"${createHash('sha256').update(payload).digest('hex')}"`;

    reply.header('ETag', tag).header('Cache-Control', 'private, no-cache');

    const vary = String(reply.getHeader('vary') ?? '')
      .split(',')
      .map(value => value.trim())
      .filter(Boolean);

    reply.header('Vary', [...new Set([...vary, 'Authorization', 'Cookie'])].join(', '));

    if (
      request.headers['if-none-match']
        ?.split(',')
        .some(value => value.trim() === '*' || value.trim().replace(/^W\//, '') === tag)
    ) {
      reply.code(304);
      return null;
    }

    return payload;
  });
}

/** Policy versions identify the representation within the requested scope. */
export function policyRead(
  request: FastifyRequest,
  reply: FastifyReply,
  view: { version: string },
) {
  const tag = `"${view.version}"`;

  reply
    .header('Cache-Control', 'private, no-cache')
    .header('ETag', tag)
    .header('Vary', 'Authorization, Cookie');

  if (
    request.headers['if-none-match']
      ?.split(',')
      .some(value => value.trim() === '*' || value.trim().replace(/^W\//, '') === tag)
  ) {
    return reply.code(304).send();
  }

  return view;
}

/** Enforce If-Match so an update cannot overwrite a newer policy; true if the header was sent. */
export function policyMatch(request: FastifyRequest, version: string): boolean {
  const match = request.headers['if-match'];

  if (
    match !== undefined &&
    !match.split(',').some(value => value.trim() === '*' || value.trim() === `"${version}"`)
  ) {
    throw Object.assign(new Error('Version precondition failed'), { statusCode: 412 });
  }

  return match !== undefined;
}
