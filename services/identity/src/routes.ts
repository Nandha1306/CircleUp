// Fastify boundary: validate HTTP input and translate internal decisions into contract responses.
import type { FastifyError, FastifyInstance } from 'fastify';
import type { OtpDelivery } from './otp-delivery.js';
import { RequestEmailOtp } from './request-email-otp.js';
import { IdentityError, type PostgresRegistrationStore, type RegistrationProfile, type SessionResponse, type VerifiedAccount } from './registration/store.js';

export interface IdentityDependencies {
  store: Pick<PostgresRegistrationStore, 'issue' | 'verify' | 'ready'>;
  delivery: OtpDelivery;
  session: (account: VerifiedAccount) => SessionResponse;
}

/** Check unknown keys before Fastify's default validator can strip them from the body. */
function assertProperties(value: unknown, allowed: string[]): void {
  if (value && typeof value === 'object' && !Array.isArray(value) &&
      Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new IdentityError(400, 'INVALID_REQUEST', 'Unexpected request property');
  }
}

/** Keep HTTP validation/response mapping here and account transactions in the store. */
export function register(app: FastifyInstance, dependencies?: IdentityDependencies) {
  const requestOtp = dependencies ? new RequestEmailOtp(dependencies.store, dependencies.delivery) : undefined;

  // Convert expected and unexpected failures into stable Problem JSON without leaking provider details.
  app.setErrorHandler<FastifyError>((error, request, reply) => {
    const known = error instanceof IdentityError;
    const status = known ? error.status : error.statusCode && error.statusCode < 500 ? error.statusCode : 503;
    // Never return database/provider messages, submitted codes, profile data or connection details.
    reply.code(status).type('application/problem+json').send({ type: `urn:circleup:error:${status}`,
      title: known ? error.message : status < 500 ? 'Invalid request' : 'Identity is unavailable',
      status, code: known ? error.code : status < 500 ? 'INVALID_REQUEST' : 'DEPENDENCY_UNAVAILABLE', requestId: request.id });
  });

  // Intercept readiness only; ordinary requests and the shared liveness endpoint continue normally.
  app.addHook('onRequest', async (request, reply) => {
    if (request.url.split('?')[0] !== '/readyz') return;
    try {
      if (!dependencies) throw new Error('Identity dependencies missing');
      await dependencies.store.ready();
    } catch {
      return reply.code(503).send({ service: 'identity', status: 'not-ready' });
    }
  });

  // Runtime schemas validate actual JSON; TypeScript Body types alone cannot validate client input.
  const email = { type: 'string', format: 'email', maxLength: 254 };
  // Request handler: issue and deliver a code, then acknowledge without revealing account existence.
  app.post<{ Body: { email: string } }>('/v1/auth/otp/request', {
    // Reject unknown keys before Fastify's schema validator can remove them.
    preValidation: async (request) => { assertProperties(request.body, ['email']); },
    schema: { body: { type: 'object', required: ['email'], additionalProperties: false, properties: { email } } },
  }, async (request, reply) => {
    if (!requestOtp) throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Identity is unavailable');
    const result = await requestOtp.request(request.body.email);
    if (!result.sent) {
      if (result.reason === 'RESEND_COOLDOWN') {
        reply.header('Retry-After', Math.ceil(result.retryAfterMs / 1000));
        throw new IdentityError(429, 'RESEND_COOLDOWN', 'Wait before requesting another code');
      }
      throw new IdentityError(503, 'DELIVERY_UNAVAILABLE', 'Code delivery is unavailable');
    }
    // No account-existence lookup, OTP digits, token or user profile escapes this response.
    return reply.code(202).send({ accepted: true });
  });

  // Verification handler: validate input, refuse unimplemented MFA, then delegate the account transaction.
  app.post<{ Body: { email: string; code: string; profile?: RegistrationProfile; admin?: boolean } }>('/v1/auth/otp/verify', {
    // Validate allowed keys at both the outer body and nested profile levels.
    preValidation: async (request) => {
      assertProperties(request.body, ['email', 'code', 'profile', 'admin']);
      if (request.body) assertProperties(request.body.profile, ['displayName', 'dateOfBirth', 'region', 'consentVersion']);
    },
    schema: { body: { type: 'object', required: ['email', 'code'], additionalProperties: false,
      properties: { email, code: { type: 'string', pattern: '^[0-9]{6}$' }, admin: { type: 'boolean' },
        profile: { type: 'object', required: ['displayName', 'dateOfBirth', 'region', 'consentVersion'], additionalProperties: false,
          properties: { displayName: { type: 'string', minLength: 1, maxLength: 80 },
            dateOfBirth: { type: 'string', format: 'date' }, region: { type: 'string', pattern: '^[A-Z]{2}$' },
            consentVersion: { type: 'string', minLength: 1, maxLength: 40 } } } } } },
  }, async (request) => {
    if (!dependencies) throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Identity is unavailable');
    if (request.body.admin) throw new IdentityError(503, 'ADMIN_MFA_UNAVAILABLE', 'Admin MFA is not configured');
    return dependencies.store.verify(request.body.email, request.body.code, request.body.profile, dependencies.session);
  });
}
