import type { FastifyInstance, FastifyRequest } from 'fastify';
import { IdentityError } from '../registration/errors.js';
import type { GuardianService } from './service.js';

// Body schema shared by the two routes that invite a parent by email.
const emailBody = {
  type: 'object',
  required: ['email'],
  additionalProperties: false,
  properties: { email: { type: 'string', format: 'email', maxLength: 254 } },
};

// URL parameter schema shared by the link routes.
const linkParams = {
  type: 'object',
  required: ['linkId'],
  properties: { linkId: { type: 'string', format: 'uuid' } },
};

/** Expose the parent-link operations. signedIn also accepts a teen who is still waiting. */
export function registerGuardians(
  app: FastifyInstance,
  guardians: GuardianService | undefined,
  signedIn: (request: FastifyRequest) => Promise<string>,
  assertProperties: (value: unknown, allowed: string[]) => void,
): void {
  /** Fail with 503 when parent links are not configured. */
  function service(): GuardianService {
    if (!guardians) {
      throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Parent links are unavailable');
    }

    return guardians;
  }

  // Show my parent links and requests.
  app.get('/v1/auth/guardianship', async request => service().overview(await signedIn(request)));

  // A teen asks a parent by email.
  app.post<{ Body: { email: string } }>(
    '/v1/auth/guardian-links',
    {
      preValidation: async request => assertProperties(request.body, ['email']),
      schema: { body: emailBody },
    },
    async (request, reply) => {
      const { link, created } = await service().request(
        await signedIn(request),
        request.body.email,
      );

      return reply.code(created ? 201 : 200).send(link);
    },
  );

  // A current parent asks another adult to take over their link.
  app.post<{ Params: { linkId: string }; Body: { email: string } }>(
    '/v1/auth/guardian-links/:linkId/replacement',
    {
      preValidation: async request => assertProperties(request.body, ['email']),
      schema: { params: linkParams, body: emailBody },
    },
    async (request, reply) => {
      const { link, created } = await service().replace(
        await signedIn(request),
        request.params.linkId,
        request.body.email,
      );

      return reply.code(created ? 201 : 200).send(link);
    },
  );

  app.post<{
    Params: { linkId: string };
    Body: { decision: 'accept' | 'decline'; consentVersion?: string };
  }>(
    // The parent accepts or declines.
    '/v1/auth/guardian-links/:linkId/decision',
    {
      preValidation: async request =>
        assertProperties(request.body, ['decision', 'consentVersion']),
      schema: {
        params: linkParams,
        body: {
          type: 'object',
          required: ['decision'],
          additionalProperties: false,
          properties: {
            decision: { type: 'string', enum: ['accept', 'decline'] },
            consentVersion: { type: 'string', minLength: 1, maxLength: 40 },
          },
        },
      },
    },
    async (request, reply) => {
      const { decision, consentVersion } = request.body;

      await service().answer(
        await signedIn(request),
        request.params.linkId,
        decision,
        consentVersion,
        request.id,
      );

      return reply.code(204).send();
    },
  );

  // Cancel a request or handover, or withdraw approval.
  app.delete<{ Params: { linkId: string } }>(
    '/v1/auth/guardian-links/:linkId',
    {
      schema: { params: linkParams },
    },
    async (request, reply) => {
      await service().end(await signedIn(request), request.params.linkId, request.id);
      return reply.code(204).send();
    },
  );
}
