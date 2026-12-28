import { it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import {
  eligibilityService,
  identityChecker,
  identityClients,
  identityNames,
  identityTeacher,
  identityRegion,
} from './eligibility.js';

it('uses the account region and refuses missing, invalid or unavailable region answers', async () => {
  const app = Fastify();
  const server = new grpc.Server();
  const replies = ['GB', '', 'india'];

  server.addService(eligibilityService(), {
    GetAccountRegion(
      _call: grpc.ServerUnaryCall<unknown, unknown>,
      done: grpc.sendUnaryData<unknown>,
    ) {
      const region = replies.shift();

      if (region === undefined) {
        done({ code: grpc.status.UNAVAILABLE, message: 'offline' });
      } else {
        done(null, { region });
      }
    },
  });

  try {
    const port = await new Promise<number>((resolve, reject) => {
      server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (error, port) => {
        if (error) reject(error);
        else resolve(port);
      });
    });
    const region = identityRegion(app, `127.0.0.1:${port}`, grpc.credentials.createInsecure());

    expect(await region('11111111-1111-4111-8111-111111111111')).toBe('GB');

    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(region('11111111-1111-4111-8111-111111111111')).rejects.toMatchObject({
        statusCode: 503,
      });
    }
  } finally {
    await app.close();
    server.forceShutdown();
  }
});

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

it('asks Identity for names in batches of 200 and fails when Identity does', async () => {
  const app = Fastify(),
    server = new grpc.Server();
  const sizes: number[] = [];
  let offline = false;
  server.addService(
    loadSync('docs v2/internal.proto')['circleup.internal.v1.ProfileService'] as grpc.ServiceDefinition,
    {
      ListDisplayNames(
        call: grpc.ServerUnaryCall<{ userIds: string[] }, unknown>,
        done: grpc.sendUnaryData<unknown>,
      ) {
        if (offline) return done({ code: grpc.status.UNAVAILABLE, message: 'offline' });
        sizes.push(call.request.userIds.length);
        done(null, { accounts: call.request.userIds.map(id => ({ id, displayName: 'Name ' + id })) });
      },
    },
  );
  try {
    const port = await new Promise<number>((resolve, reject) =>
      server.bindAsync(
        '127.0.0.1:0',
        grpc.ServerCredentials.createInsecure(),
        (e, n) => (e ? reject(e) : resolve(n)),
      ),
    );
    const names = identityNames(app, '127.0.0.1:' + port, grpc.credentials.createInsecure());
    const ids = Array.from({ length: 201 }, (_, i) => String(i));

    expect(await names(ids)).toEqual(ids.map(id => ({ id, displayName: 'Name ' + id })));
    expect(sizes.sort((a, b) => a - b)).toEqual([1, 200]);
    offline = true;
    await expect(names(['1'])).rejects.toMatchObject({ statusCode: 503 });
  } finally {
    await app.close();
    server.forceShutdown();
  }
});

it('checks teacher status and refuses missing fields or Identity errors', async () => {
  const app = Fastify(),
    server = new grpc.Server();
  let mode: 'true' | 'false' | 'missing' | 'offline' = 'true';
  server.addService(
    loadSync('docs v2/internal.proto')['circleup.internal.v1.ProfileService'] as grpc.ServiceDefinition,
    {
      CheckTeacher(
        _call: grpc.ServerUnaryCall<{ userId: string }, unknown>,
        done: grpc.sendUnaryData<unknown>,
      ) {
        if (mode === 'offline') return done({ code: grpc.status.UNAVAILABLE, message: 'offline' });
        if (mode === 'missing') return done(null, {});
        done(null, { teacher: mode === 'true' });
      },
    },
  );
  try {
    const port = await new Promise<number>((resolve, reject) =>
      server.bindAsync(
        '127.0.0.1:0',
        grpc.ServerCredentials.createInsecure(),
        (e, n) => (e ? reject(e) : resolve(n)),
      ),
    );
    const teacher = identityTeacher(app, '127.0.0.1:' + port, grpc.credentials.createInsecure());
    const userId = '11111111-1111-4111-8111-111111111111';

    expect(await teacher(userId)).toBe(true);
    mode = 'false';
    expect(await teacher(userId)).toBe(false);
    mode = 'missing';
    await expect(teacher(userId)).rejects.toMatchObject({ statusCode: 503 });
    mode = 'offline';
    await expect(teacher(userId)).rejects.toMatchObject({ statusCode: 503 });
  } finally {
    await app.close();
    server.forceShutdown();
  }
});

it('marks only demo user 1 as a teacher in local demo mode', async () => {
  const app = Fastify();
  try {
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('GROUPS_IDENTITY_TARGET', undefined);
    const clients = identityClients(app);

    expect(await clients.teacher('11111111-1111-4111-8111-111111111111')).toBe(true);
    expect(await clients.teacher('22222222-2222-4222-8222-222222222222')).toBe(false);
  } finally {
    vi.unstubAllEnvs();
    await app.close();
  }
});
