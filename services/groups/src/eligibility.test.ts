import { it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import * as grpc from '@grpc/grpc-js';
import {
  eligibilityService,
  identityChecker,
  identityClients,
} from './eligibility.js';

it('refuses incomplete Identity configuration even in the demo', async () => {
  const app = Fastify();
  try {
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('GROUPS_IDENTITY_TARGET', 'localhost:9000');
    vi.stubEnv('GROUPS_IDENTITY_TLS_DIR', undefined);
    expect(() => identityClients(app)).toThrow(/client TLS/);
  } finally {
    vi.unstubAllEnvs();
    await app.close();
  }
});

it('checks the current age bounds, rejects stale decisions and fails closed on RPC errors', async () => {
  const app = Fastify(),
    server = new grpc.Server();
  const requests: unknown[] = [];
  server.addService(eligibilityService(), {
    CheckJoinEligibility(
      call: grpc.ServerUnaryCall<unknown, unknown>,
      done: grpc.sendUnaryData<unknown>,
    ) {
      requests.push(call.request);
      if (requests.length === 4)
        return done({ code: grpc.status.UNAVAILABLE, message: 'offline' });
      done(null, {
        eligible: requests.length !== 2,
        policyVersion: requests.length === 3 ? 'v1' : 'v2',
        // The fifth reply imitates an older Identity that does not know about parents.
        ...(requests.length === 5 ? {} : { parentApprovalRequired: requests.length === 2 }),
      });
    },
  });
  try {
    // Plaintext is confined to this ephemeral loopback test.
    const port = await new Promise<number>((resolve, reject) =>
      server.bindAsync(
        '127.0.0.1:0',
        grpc.ServerCredentials.createInsecure(),
        (e, n) => (e ? reject(e) : resolve(n)),
      ),
    );
    const check = identityChecker(
      app,
      '127.0.0.1:' + port,
      grpc.credentials.createInsecure(),
      'Asia/Kolkata',
    );
    const user = { id: '11111111-1111-4111-8111-111111111111', age: 25 },
      policy = { min_age: 18, max_age: 90, revision: '2' };
    expect(await check(user, policy)).toEqual({ eligible: true, needsParent: false });
    expect(requests[0]).toEqual({
      userId: user.id,
      minimumAge: 18,
      maximumAge: 90,
      policyVersion: 'v2',
      scopeTimeZone: 'Asia/Kolkata',
    });
    expect(await check(user, policy)).toEqual({ eligible: false, needsParent: true });
    for (let reply = 3; reply <= 5; reply++) await expect(check(user, policy)).rejects.toMatchObject({
      statusCode: 503,
    });
  } finally {
    await app.close();
    server.forceShutdown();
  }
});
