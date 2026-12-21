import * as grpc from '@grpc/grpc-js';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { EligibilityService } from '../services/identity/src/eligibility/service.js';
import { eligibilityDefinition, startEligibility } from '../services/identity/src/eligibility/server.js';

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
