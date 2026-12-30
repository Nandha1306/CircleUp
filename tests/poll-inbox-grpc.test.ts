import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EligibleMembersGrpc } from '../services/notifications/src/eligible-members-grpc.js';
import { testCertificates } from './helpers/identity-fixtures.js';

describe('EligibleMembersGrpc client validation and pagination', () => {
  const groupId = randomUUID();
  const userA = randomUUID();
  const userB = randomUUID();
  const userC = randomUUID();

  let server: grpc.Server;
  let port: number;
  let tlsDir: string;
  let untrustedTlsDir: string;
  let calls: Array<{ group_id: string; page_size: number; page_token: string; include_forming: boolean }> = [];
  let handler: (
    request: { group_id: string; page_size: number; page_token: string; include_forming: boolean },
    done: grpc.sendUnaryData<{ user_ids: string[]; next_page_token: string }>,
  ) => void;

  beforeAll(async () => {
    const certificates = testCertificates();
    mkdirSync(resolve('.tmp'), { recursive: true });
    tlsDir = mkdtempSync(resolve('.tmp/poll-grpc-trusted-'));
    for (const [target, source] of [
      ['ca.pem', 'ca.pem'],
      ['key.pem', 'notifications-key.pem'],
      ['cert.pem', 'notifications.pem'],
    ]) {
      writeFileSync(join(tlsDir, target), certificates.read(source));
    }
    untrustedTlsDir = mkdtempSync(resolve('.tmp/poll-grpc-untrusted-'));
    for (const [target, source] of [
      ['ca.pem', 'ca.pem'],
      ['key.pem', 'events-key.pem'],
      ['cert.pem', 'events.pem'],
    ]) {
      writeFileSync(join(untrustedTlsDir, target), certificates.read(source));
    }

    const definition = loadSync('docs v2/internal.proto', {
      keepCase: true, longs: String, enums: String, defaults: true, oneofs: true,
    });
    const service = (grpc.loadPackageDefinition(definition) as unknown as {
      circleup: { internal: { v1: { MembershipService: grpc.ServiceClientConstructor } } };
    }).circleup.internal.v1.MembershipService.service;

    server = new grpc.Server();
    server.addService(service, {
      CheckMembership: (
        _call: grpc.ServerUnaryCall<unknown, unknown>,
        done: grpc.sendUnaryData<unknown>,
      ) => done({ code: grpc.status.UNIMPLEMENTED, message: 'unused' }),
      ListEligibleGroupMembers: (
        call: grpc.ServerUnaryCall<{
          group_id: string; page_size: number; page_token: string; include_forming: boolean;
        }, unknown>,
        done: grpc.sendUnaryData<{ user_ids: string[]; next_page_token: string }>,
      ) => {
        calls.push(call.request);
        handler(call.request, done);
      },
    });

    port = await new Promise<number>((resolvePort, rejectPort) => {
      server.bindAsync(
        '127.0.0.1:0',
        grpc.ServerCredentials.createSsl(
          certificates.read('ca.pem'),
          [{ private_key: certificates.read('server-key.pem'), cert_chain: certificates.read('server.pem') }],
          true,
        ),
        (error, boundPort) => (error ? rejectPort(error) : resolvePort(boundPort)),
      );
    });
  }, 30_000);

  beforeEach(() => {
    calls = [];
    handler = (_req, done) => done(null, { user_ids: [], next_page_token: '' });
  });

  afterAll(() => {
    server?.forceShutdown();
  });

  function makeClient(dir = tlsDir) {
    return new EligibleMembersGrpc({
      address: 'localhost:' + port,
      caPath: join(dir, 'ca.pem'),
      certPath: join(dir, 'cert.pem'),
      keyPath: join(dir, 'key.pem'),
    });
  }

  it('requests include_forming=true and aggregates deduplicated users across pages', async () => {
    handler = (req, done) => {
      if (!req.page_token) return done(null, { user_ids: [userA, userB], next_page_token: 'page-2' });
      if (req.page_token === 'page-2') return done(null, { user_ids: [userB, userC], next_page_token: '' });
      return done({ code: grpc.status.INVALID_ARGUMENT, message: 'unexpected token' });
    };
    const client = makeClient();
    try {
      const members = await client.currentMembers(groupId);
      expect(members.sort()).toEqual([userA, userB, userC].sort());
      expect(calls).toHaveLength(2);
      expect(calls[0]).toMatchObject({ group_id: groupId, page_size: 200, page_token: '', include_forming: true });
      expect(calls[1]).toMatchObject({ group_id: groupId, page_size: 200, page_token: 'page-2', include_forming: true });
    } finally {
      client.close();
    }
  });

  it('supports call eligibility without forming circles and binds blocking to the caller', async () => {
    handler = (_req, done) => done(null, { user_ids: [userA], next_page_token: '' });
    const client = makeClient();
    try {
      expect(await client.currentMembers(groupId, userB, false)).toEqual([userA]);
      expect(calls[0]).toMatchObject({
        group_id: groupId,
        caused_by: userB,
        include_forming: false,
      });
    } finally {
      client.close();
    }
  });

  it('rejects invalid group IDs without making an RPC call', async () => {
    const client = makeClient();
    try {
      await expect(client.currentMembers('not-a-uuid')).rejects.toThrow('Invalid group ID');
      expect(calls).toHaveLength(0);
    } finally {
      client.close();
    }
  });

  it('rejects malformed member IDs, cursor loops and oversized cursors', async () => {
    const client = makeClient();
    try {
      handler = (_req, done) => done(null, { user_ids: ['bad-id'], next_page_token: '' });
      await expect(client.currentMembers(groupId)).rejects.toThrow('Invalid Groups member page');

      handler = (_req, done) => done(null, { user_ids: [userA], next_page_token: 'loop-token' });
      await expect(client.currentMembers(groupId)).rejects.toThrow('Groups member cursor loop');

      handler = (_req, done) => done(null, { user_ids: [userA], next_page_token: 'x'.repeat(257) });
      await expect(client.currentMembers(groupId)).rejects.toThrow('Invalid Groups member cursor');
    } finally {
      client.close();
    }
  });

  it('fails closed when the RPC returns permission denied or error', async () => {
    handler = (_req, done) => done({ code: grpc.status.PERMISSION_DENIED, message: 'denied' });
    const client = makeClient(untrustedTlsDir);
    try {
      await expect(client.currentMembers(groupId)).rejects.toThrow('Groups member list unavailable');
    } finally {
      client.close();
    }
  });
});
