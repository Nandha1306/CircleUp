// Fastify boundary: validate HTTP input and translate internal decisions into contract responses.
import type { FastifyError, FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import { refreshSchema, requestOtpSchema, verifyOtpSchema } from './http-schemas.js';
import type { SessionOperations } from './sessions/types.js';
import {
  accessCredential,
  clearSession,
  refreshCredential,
  sendSession,
  sessionClient,
} from './sessions/transport.js';
import type { OtpDelivery } from './otp-delivery.js';
import { RequestEmailOtp } from './request-email-otp.js';
import { IdentityError } from './registration/errors.js';
import type {
  RegistrationOperations,
  RegistrationProfile,
  SessionFactory,
} from './registration/types.js';
import type { AdminService } from './admin.js';
import type { ProfileService } from './profile.js';
import type { GuardianService } from './guardians/service.js';
import { registerGuardians } from './guardians/routes.js';
import { parseScope, parseUpdate, type IdentityPolicies } from './policies.js';
import type { TeacherService } from './teachers.js';
import type { AccountDeletions } from './deletions.js';
import { memberExport } from './export.js';
import { policyMatch } from '../../../packages/server/policy-http.js';

/** Services the routes need; missing ones make their routes answer 503. */
export interface IdentityDependencies {
  registration: RegistrationOperations;
  delivery: OtpDelivery;
  session: SessionFactory;
  sessions?: SessionOperations;
  webOrigin?: string;
  adminWebOrigin?: string;
  admin?: AdminService;
  profile?: ProfileService;
  guardians?: GuardianService;
  policies?: IdentityPolicies;
  teachers?: TeacherService;
  deletions?: AccountDeletions;
  pool?: Pool;
}

/** Check unknown keys before Fastify's default validator can strip them from the body. */
function assertProperties(value: unknown, allowed: string[]): void {
  if (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).some((key) => !allowed.includes(key))
  ) {
    throw new IdentityError(400, 'INVALID_REQUEST', 'Unexpected request property');
  }
}

/** Keep HTTP response mapping here; service/repository modules own registration transactions. */
export function register(app: FastifyInstance, dependencies?: IdentityDependencies) {
  app.register(cookie);

  app.addHook('onRequest', async (request, reply) => {
    if (
      request.url.startsWith('/v1/auth/') ||
      request.url.split('?')[0] === '/v1/admin/teachers' ||
      request.url.startsWith('/v1/admin/users') ||
      request.url.split('?')[0] === '/v1/admin/totals/accounts'
    ) {
      reply.header('Cache-Control', 'no-store');
    }
  });

  if (dependencies?.sessions) {
    if (!dependencies.webOrigin) throw new Error('Web origin is required for sessions');

    app.register(cors, {
      origin: [
        dependencies.webOrigin,
        ...(dependencies.adminWebOrigin ? [dependencies.adminWebOrigin] : []),
      ],
      credentials: true,
      methods: ['GET', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-CircleUp-Client',
        'Idempotency-Key',
        'If-Match',
        'If-None-Match',
      ],
      exposedHeaders: ['ETag'],
    });
  }

  const requestOtp = dependencies
    ? new RequestEmailOtp(dependencies.registration, dependencies.delivery)
    : undefined;

  /** Read and check the bearer token from an admin request. */
  function adminToken(request: FastifyRequest): string {
    const token = /^Bearer ([^\s]+)$/.exec(request.headers.authorization ?? '')?.[1];

    if (!token || token.length > 8192) {
      throw new IdentityError(401, 'ADMIN_REQUIRED', 'Admin access required');
    }

    return token;
  }

  app.get('/v1/admin/users', async request => {
    if (!dependencies?.admin) {
      throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Admin access unavailable');
    }

    return dependencies.admin.listUsers(adminToken(request), request.query);
  });

  app.post('/v1/admin/users/names', async request => {
    if (!dependencies?.admin) {
      throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Admin access unavailable');
    }

    return dependencies.admin.reportNames(adminToken(request), request.body);
  });

  // Numbers for the admin dashboard.
  app.get('/v1/admin/totals/accounts', async request => {
    if (!dependencies?.admin) {
      throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Admin access unavailable');
    }

    return dependencies.admin.accountTotals(adminToken(request));
  });

  app.post<{ Params: { userId: string } }>('/v1/admin/users/:userId/moderation', async request => {
    if (!dependencies?.admin) {
      throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Admin access unavailable');
    }

    return dependencies.admin.moderateUser(
      adminToken(request),
      request.params.userId,
      request.headers['idempotency-key'],
      request.body,
      request.id,
    );
  });

  /** Require an admin who may manage this scope. */
  async function policyAdmin(request: FastifyRequest, scope: import('./policies.js').Scope) {
    if (!dependencies?.admin || !dependencies.policies) {
      throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Identity policies unavailable');
    }

    return dependencies.admin.authorize(adminToken(request), scope);
  }

  /** Require a global Identity admin and the teacher service. */
  async function teacherAdmin(request: FastifyRequest) {
    if (!dependencies?.admin || !dependencies.teachers) {
      throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Teachers unavailable');
    }

    const adminId = await dependencies.admin.authorize(adminToken(request), { type: 'global' });

    return { adminId, teachers: dependencies.teachers };
  }

  // List accounts currently marked as teachers.
  app.get('/v1/admin/teachers', async request => {
    const { teachers } = await teacherAdmin(request);

    return { items: await teachers.list() };
  });

  // Grant or remove teacher status for one adult account.
  app.put<{ Body: { email: string; teacher: boolean } }>(
    '/v1/admin/teachers',
    {
      preValidation: async request => {
        assertProperties(request.body, ['email', 'teacher']);

        const body = request.body as Record<string, unknown> | null | undefined;

        // Fastify coerces strings like "true" to booleans by default; require a real boolean.
        if (
          body &&
          typeof body === 'object' &&
          !Array.isArray(body) &&
          typeof body.teacher !== 'boolean'
        ) {
          throw new IdentityError(400, 'INVALID_REQUEST', 'teacher must be a boolean');
        }
      },
      schema: {
        body: {
          type: 'object',
          required: ['email', 'teacher'],
          additionalProperties: false,
          properties: {
            email: { type: 'string', minLength: 3, maxLength: 254 },
            teacher: { type: 'boolean' },
          },
        },
      },
    },
    async request => {
      const { adminId, teachers } = await teacherAdmin(request);

      return teachers.set(adminId, request.body.email, request.body.teacher, request.id);
    },
  );

  /** Read the policy scope from the query string. */
  function policyScope(request: FastifyRequest) {
    const query = request.query as Record<string, unknown>;

    if (Object.keys(query).some(key => !['scopeType', 'scopeId'].includes(key))) {
      throw new IdentityError(400, 'INVALID_POLICY_INPUT', 'Unexpected query');
    }

    return parseScope({
      type: query.scopeType,
      ...(query.scopeId !== undefined ? { id: query.scopeId } : {}),
    });
  }

  /** Require the header that makes a policy write safe to retry. */
  function policyKey(request: FastifyRequest): string {
    const key = request.headers['idempotency-key'];

    if (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{8,128}$/.test(key)) {
      throw new IdentityError(400, 'INVALID_POLICY_INPUT', 'Idempotency key required');
    }

    return key;
  }

  // Read the policy; 304 if the client's copy is current.
  app.get('/v1/admin/policies/identity', async (request, reply) => {
    const scope = policyScope(request);

    await policyAdmin(request, scope);
    const view = await dependencies!.policies!.read(scope);
    const etag = `"${view.version}"`;

    reply.header('Cache-Control', 'private, no-cache').header('ETag', etag);

    if (
      request.headers['if-none-match']
        ?.split(',')
        .some(tag => tag.trim() === '*' || tag.trim().replace(/^W\//, '') === etag)
    ) {
      return reply.code(304).send();
    }

    return view;
  });

  // Update the policy.
  app.put('/v1/admin/policies/identity', async request => {
    const input = parseUpdate(request.body);
    const actor = await policyAdmin(request, input.scope);
    const conditional = policyMatch(request, input.expectedVersion);

    return dependencies!.policies!.update(
      actor,
      policyKey(request),
      input,
      request.id,
      undefined,
      conditional,
    );
  });

  // Past versions.
  app.get('/v1/admin/policies/identity/history', async request => {
    const query = request.query as Record<string, unknown>;
    const { before, ...scopeQuery } = query;

    if (before !== undefined && (typeof before !== 'string' || !/^[1-9][0-9]{0,8}$/.test(before))) {
      throw new IdentityError(400, 'INVALID_POLICY_INPUT', 'Invalid history cursor');
    }

    const scope = parseScope({
      type: scopeQuery.scopeType,
      ...(scopeQuery.scopeId !== undefined ? { id: scopeQuery.scopeId } : {}),
    });

    if (Object.keys(scopeQuery).some(key => !['scopeType', 'scopeId'].includes(key))) {
      throw new IdentityError(400, 'INVALID_POLICY_INPUT', 'Unexpected query');
    }

    await policyAdmin(request, scope);
    const rows = await dependencies!.policies!.history(scope, before ? Number(before) : undefined);

    return {
      items: rows.slice(0, 100),
      ...(rows.length > 100 ? { nextCursor: String(rows[99].version) } : {}),
    };
  });

  // Which limits apply to a region and organization.
  app.get('/v1/admin/policies/identity/resolve', async request => {
    const query = request.query as Record<string, unknown>;

    if (Object.keys(query).some(key => !['region', 'organization'].includes(key))) {
      throw new IdentityError(400, 'INVALID_POLICY_INPUT', 'Unexpected query');
    }

    const region =
      query.region === undefined ? undefined : parseScope({ type: 'region', id: query.region });

    const organization =
      query.organization === undefined
        ? undefined
        : parseScope({ type: 'organization', id: query.organization });

    await policyAdmin(request, region ?? organization ?? { type: 'global' });
    if (region && organization) await policyAdmin(request, organization);

    return dependencies!.policies!.resolve(
      region?.type === 'region' ? region.id : undefined,
      organization?.type === 'organization' ? organization.id : undefined,
    );
  });

  // Restore an old version.
  app.post('/v1/admin/policies/identity/rollback', async request => {
    const body = request.body as Record<string, unknown>;

    if (
      !body ||
      typeof body.version !== 'string' ||
      !/^v[1-9][0-9]{0,8}$/.test(body.version) ||
      typeof body.expectedVersion !== 'string' ||
      !/^v(0|[1-9][0-9]{0,8})$/.test(body.expectedVersion) ||
      typeof body.reason !== 'string' ||
      !body.reason.trim() ||
      body.reason.length > 400
    ) {
      throw new IdentityError(400, 'INVALID_POLICY_INPUT', 'Invalid rollback');
    }

    const scope = parseScope(body.scope);
    const actor = await policyAdmin(request, scope);

    return dependencies!.policies!.rollback(
      actor,
      policyKey(request),
      scope,
      body.version.slice(1),
      body.expectedVersion,
      body.reason,
      request.id,
      policyMatch(request, body.expectedVersion),
    );
  });

  /** Read the access credential after checking which kind of client is calling. */
  function memberCredential(request: FastifyRequest): string {
    // Browsers omit Origin on same-origin GETs; Fetch Metadata still identifies that read.
    // Writes continue to require the existing exact-Origin transport check.
    const sameOriginRead =
      request.method === 'GET' &&
      request.headers['x-circleup-client'] === 'web' &&
      request.headers.origin === undefined &&
      request.headers['sec-fetch-site'] === 'same-origin';

    const client = sameOriginRead
      ? 'web'
      : sessionClient(request, dependencies!.webOrigin!, dependencies!.adminWebOrigin);

    return accessCredential(request, client);
  }

  /** The signed-in account and the profile service. */
  async function profileAccount(request: FastifyRequest) {
    if (!dependencies?.sessions || !dependencies.profile) {
      throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Identity profile is unavailable');
    }

    const identity = await dependencies.sessions.authenticate(memberCredential(request));

    return { accountId: identity.accountId, profile: dependencies.profile };
  }

  // Read my profile.
  app.get('/v1/auth/profile', async request => {
    const { accountId, profile } = await profileAccount(request);

    return profile.read(accountId);
  });

  // Download everything Identity stores about this signed-in member.
  app.get('/v1/auth/export', async request => {
    if (!dependencies?.sessions) {
      throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Identity export is unavailable');
    }

    const identity = await dependencies.sessions.authenticate(memberCredential(request));

    if (!dependencies.pool) {
      throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Identity export is unavailable');
    }

    return memberExport(dependencies.pool, identity.accountId);
  });

  // Read whether this account has a scheduled deletion. Waiting teens may call this.
  app.get('/v1/auth/deletion', async request => {
    if (!dependencies?.sessions || !dependencies.deletions) {
      throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Account deletion is unavailable');
    }

    const identity = await dependencies.sessions.authenticateWaiting(memberCredential(request));

    return dependencies.deletions.status(identity.accountId);
  });

  // Confirm with a fresh email code, then schedule deletion in 7 days and sign out everywhere.
  app.post<{ Body: { code: string } }>(
    '/v1/auth/deletion',
    {
      preValidation: async request => assertProperties(request.body, ['code']),
      schema: {
        body: {
          type: 'object',
          required: ['code'],
          additionalProperties: false,
          properties: {
            code: { type: 'string', pattern: '^[0-9]{6}$' },
          },
        },
      },
    },
    async (request, reply) => {
      if (!dependencies?.sessions || !dependencies.deletions) {
        throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Account deletion is unavailable');
      }

      const client = sessionClient(request, dependencies.webOrigin!, dependencies.adminWebOrigin);
      const identity = await dependencies.sessions.authenticateWaiting(
        accessCredential(request, client),
      );

      await dependencies.registration.confirmCode(identity.email, request.body.code);
      const result = await dependencies.deletions.schedule(identity.accountId, request.id);

      if (client === 'web') clearSession(reply);

      return result;
    },
  );

  // Cancel a scheduled deletion while the 7-day wait has not passed.
  app.delete('/v1/auth/deletion', async (request, reply) => {
    if (!dependencies?.sessions || !dependencies.deletions) {
      throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Account deletion is unavailable');
    }

    const client = sessionClient(request, dependencies.webOrigin!, dependencies.adminWebOrigin);
    const identity = await dependencies.sessions.authenticateWaiting(
      accessCredential(request, client),
    );

    await dependencies.deletions.cancel(identity.accountId);

    return reply.code(204).send();
  });

  // Change my display name.
  app.patch<{ Body: { displayName: string } }>(
    '/v1/auth/profile',
    {
      preValidation: async request => assertProperties(request.body, ['displayName']),
      schema: {
        body: {
          type: 'object',
          required: ['displayName'],
          additionalProperties: false,
          properties: {
            displayName: { type: 'string', minLength: 1, maxLength: 80 },
          },
        },
      },
    },
    async request => {
      const { accountId, profile } = await profileAccount(request);

      return profile.rename(accountId, request.body.displayName);
    },
  );

  registerGuardians(
    app,
    dependencies?.guardians,
    async request => {
      if (!dependencies?.sessions) {
        throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Identity is unavailable');
      }

      return (await dependencies.sessions.authenticateWaiting(memberCredential(request))).accountId;
    },
    assertProperties,
  );

  // Convert expected and unexpected failures into stable Problem JSON without leaking provider details.
  app.setErrorHandler<FastifyError>((error, request, reply) => {
    const known = error instanceof IdentityError;

    const status = known
      ? error.status
      : error.statusCode && error.statusCode < 500
        ? error.statusCode
        : 503;

    // Never return database/provider messages, submitted codes, profile data or connection details.
    reply
      .code(status)
      .type('application/problem+json')
      .send({
        type: `urn:circleup:error:${status}`,
        title: known ? error.message : status < 500 ? 'Invalid request' : 'Identity is unavailable',
        status,
        code: known ? error.code : status < 500 ? 'INVALID_REQUEST' : 'DEPENDENCY_UNAVAILABLE',
        requestId: request.id,
      });
  });

  // Intercept readiness only; ordinary requests and the shared liveness endpoint continue normally.
  app.addHook('onRequest', async (request, reply) => {
    if (request.url.split('?')[0] !== '/readyz') return;

    try {
      if (!dependencies) throw new Error('Identity dependencies missing');
      await dependencies.registration.ready();
      await dependencies.sessions?.ready();
    } catch {
      return reply.code(503).send({ service: 'identity', status: 'not-ready' });
    }
  });

  // Request handler: issue and deliver a code, then acknowledge without revealing account existence.
  app.post<{ Body: { email: string } }>(
    '/v1/auth/otp/request',
    {
      // Reject unknown keys before Fastify's schema validator can remove them.
      preValidation: async (request) => {
        assertProperties(request.body, ['email']);
      },
      schema: requestOtpSchema,
    },
    async (request, reply) => {
      if (!requestOtp) {
        throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Identity is unavailable');
      }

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
    },
  );

  // Legacy combined admin login stays closed; elevation uses the dedicated MFA endpoint below.
  app.post<{
    Body: { email: string; code: string; profile?: RegistrationProfile; admin?: boolean };
  }>(
    '/v1/auth/otp/verify',
    {
      // Validate allowed keys at both the outer body and nested profile levels.
      preValidation: async (request) => {
        assertProperties(request.body, ['email', 'code', 'profile', 'admin']);

        if (request.body) {
          assertProperties(request.body.profile, [
            'displayName',
            'dateOfBirth',
            'region',
            'consentVersion',
          ]);
        }
      },
      schema: verifyOtpSchema,
    },
    async (request, reply) => {
      if (!dependencies) {
        throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Identity is unavailable');
      }

      if (request.body.admin) {
        throw new IdentityError(503, 'ADMIN_MFA_UNAVAILABLE', 'Admin MFA is not configured');
      }

      const client = dependencies.sessions
        ? sessionClient(request, dependencies.webOrigin!, dependencies.adminWebOrigin)
        : undefined;

      const result = await dependencies.registration.verify(
        request.body.email,
        request.body.code,
        request.body.profile,
        dependencies.session,
      );

      return client ? sendSession(reply, result, client) : result;
    },
  );

  // Both routes remain visible but fail closed when real session providers are absent.
  app.post<{ Body: { refreshToken?: string } | undefined }>(
    '/v1/auth/session/refresh',
    {
      preValidation: async (request) => {
        // A cookie-only browser refresh has no JSON body; validate it as an empty object.
        if (request.body === undefined) request.body = {};
        assertProperties(request.body, ['refreshToken']);
      },
      schema: refreshSchema,
    },
    async (request, reply) => {
      if (!dependencies?.sessions) {
        throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Identity is unavailable');
      }

      const client = sessionClient(request, dependencies.webOrigin!, dependencies.adminWebOrigin);
      const token = refreshCredential(request, client, request.body);

      try {
        const result = await dependencies.sessions.refresh(token, request.id);

        return sendSession(reply, result, client);
      } catch (error) {
        if (client === 'web' && error instanceof IdentityError && error.status === 401) {
          clearSession(reply);
        }

        throw error;
      }
    },
  );

  // Sign out this device.
  app.delete('/v1/auth/session', async (request, reply) => {
    if (!dependencies?.sessions) {
      throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Identity is unavailable');
    }

    const client = sessionClient(request, dependencies.webOrigin!, dependencies.adminWebOrigin);
    const token = accessCredential(request, client);

    try {
      await dependencies.sessions.logout(token, request.id);
    } finally {
      if (client === 'web') clearSession(reply);
    }

    return reply.code(204).send();
  });

  app.post<{ Body: { code: string } }>(
    // Elevate a normal login to admin with an authenticator code.
    '/v1/auth/admin/session',
    {
      preValidation: async request => assertProperties(request.body, ['code']),
      schema: {
        body: {
          type: 'object',
          required: ['code'],
          additionalProperties: false,
          properties: { code: { type: 'string', pattern: '^[0-9]{6}$' } },
        },
      },
    },
    async request => {
      if (!dependencies?.admin) {
        throw new IdentityError(503, 'ADMIN_MFA_UNAVAILABLE', 'Admin MFA is not configured');
      }

      const client = sessionClient(request, dependencies.webOrigin!, dependencies.adminWebOrigin);

      return dependencies.admin.elevate(accessCredential(request, client), request.body.code);
    },
  );
}
