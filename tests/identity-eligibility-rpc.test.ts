import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { expect, it } from 'vitest';
import { EligibilityService } from '../services/identity/src/eligibility/service.js';
import { eligibilityDefinition, startEligibility } from '../services/identity/src/eligibility/server.js';
import { testCertificates } from './helpers/identity-fixtures.js';

it('restricts region lookup to Groups and returns safe errors', async () => {
  const id = randomUUID();
  const certificates = testCertificates();
  const asked: string[] = [];
  let unavailable = false;
  const service = new EligibilityService({
    findBirthDate: async () => undefined,
    findRegion: async userId => {
      asked.push(userId);
      if (unavailable) throw new Error('private database details');

      return userId === id ? 'GB' : undefined;
    },
  });
  const listener = await startEligibility(service, {
    host: '127.0.0.1',
    port: 0,
    credentials: grpc.ServerCredentials.createSsl(certificates.read('ca.pem'), [{
      private_key: certificates.read('server-key.pem'),
      cert_chain: certificates.read('server.pem'),
    }], true),
    allowedClientFingerprint: certificates.groupsFingerprint,
  });
  const Client = grpc.makeGenericClientConstructor(eligibilityDefinition(), 'EligibilityService');

  async function ask(workload: string, userId: string) {
    const client = new Client(`localhost:${listener.port}`, grpc.credentials.createSsl(
      certificates.read('ca.pem'),
      certificates.read(`${workload}-key.pem`),
      certificates.read(`${workload}.pem`),
    ));

    try {
      return await new Promise((resolve, reject) => {
        client.GetAccountRegion({ userId }, (error: grpc.ServiceError | null, reply: unknown) => {
          if (error) reject(error);
          else resolve(reply);
        });
      });
    } finally {
      client.close();
    }
  }

  try {
    expect(await ask('groups', id)).toEqual({ region: 'GB' });
    await expect(ask('other', id)).rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
    await expect(ask('groups', 'invalid')).rejects.toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
    expect(asked).toEqual([id]);
    await expect(ask('groups', randomUUID())).rejects.toMatchObject({ code: grpc.status.NOT_FOUND });
    unavailable = true;
    await expect(ask('groups', id)).rejects.toMatchObject({
      code: grpc.status.UNAVAILABLE,
      details: 'Region unavailable',
    });
  } finally {
    listener.server.forceShutdown();
    rmSync(certificates.directory, { recursive: true, force: true });
  }
}, 60_000);

it('maps dependency failure safely and honors a caller deadline on loopback fixtures', async () => {
  let slow = false;
  const service = new EligibilityService({
    findBirthDate: async () => {
      if (!slow) throw new Error('private database details');
      await new Promise((resolve) => setTimeout(resolve, 100));
      return '2000-01-01';
    },
  });
  const listener = await startEligibility(service, {
    host: '127.0.0.1', port: 0, localTest: true,
    credentials: grpc.ServerCredentials.createInsecure(),
  });
  const Client = grpc.makeGenericClientConstructor(eligibilityDefinition(), 'EligibilityService');
  const client = new Client(`127.0.0.1:${listener.port}`, grpc.credentials.createInsecure());
  const request = {
    userId: randomUUID(), policyVersion: 'v1', minimumAge: 18, maximumAge: 90, scopeTimeZone: 'UTC',
  };
  const call = (deadline: number) => new Promise((resolve, reject) => {
    client.CheckJoinEligibility(request, { deadline }, (error: grpc.ServiceError | null, result: unknown) => {
      if (error) reject(error);
      else resolve(result);
    });
  });

  try {
    await expect(call(Date.now() + 2000)).rejects.toMatchObject({
      code: grpc.status.UNAVAILABLE, details: 'Eligibility unavailable',
    });
    slow = true;
    await expect(call(Date.now() + 20)).rejects.toMatchObject({ code: grpc.status.DEADLINE_EXCEEDED });
    await new Promise((resolve) => setTimeout(resolve, 120));
  } finally {
    client.close();
    listener.server.forceShutdown();
  }
});

it('gives an authorized service only ids and display names', async () => {
  const id = randomUUID();
  const asked: string[][] = [];
  const certificates = testCertificates();
  const listener = await startEligibility(new EligibilityService({ findBirthDate: async () => undefined }), {
    host: '127.0.0.1',
    port: 0,
    credentials: grpc.ServerCredentials.createSsl(certificates.read('ca.pem'), [{
      private_key: certificates.read('server-key.pem'), cert_chain: certificates.read('server.pem'),
    }], true),
    allowedClientFingerprint: certificates.groupsFingerprint,
    profiles: {
      displayNames: async userIds => {
        asked.push(userIds);
        // Extra account fields must not leave Identity.
        return [{ id, displayName: 'Pavi', email: 'private@example.test', region: 'IN' }];
      },
    },
  });
  const Client = grpc.makeClientConstructor(loadSync('docs v2/internal.proto')[
    'circleup.internal.v1.ProfileService'] as grpc.ServiceDefinition, 'ProfileService');

  /** Ask as one named workload and return the reply or the gRPC error code. */
  async function ask(workload: string, userIds: string[]) {
    const client = new Client(`localhost:${listener.port}`, grpc.credentials.createSsl(
      certificates.read('ca.pem'), certificates.read(`${workload}-key.pem`), certificates.read(`${workload}.pem`)));
    try {
      return await new Promise(resolve => client.ListDisplayNames({ userIds },
        (error: grpc.ServiceError | null, reply: unknown) => resolve(error ? error.code : reply)));
    } finally {
      client.close();
    }
  }

  try {
    expect(await ask('groups', [id])).toEqual({ accounts: [{ id, displayName: 'Pavi' }] });
    expect(await ask('other', [id])).toBe(grpc.status.PERMISSION_DENIED);
    expect(await ask('groups', [])).toBe(grpc.status.INVALID_ARGUMENT);
    expect(await ask('groups', [id, 'not-an-id'])).toBe(grpc.status.INVALID_ARGUMENT);
    expect(await ask('groups', Array.from({ length: 201 }, () => randomUUID()))).toBe(grpc.status.INVALID_ARGUMENT);
    // Rejected requests never reach the database.
    expect(asked).toEqual([[id]]);
  } finally {
    listener.server.forceShutdown();
    rmSync(certificates.directory, { recursive: true, force: true });
  }
}, 60_000);
