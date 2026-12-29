import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as grpc from '@grpc/grpc-js';
import Fastify from 'fastify';
import { exportSPKI, generateKeyPair } from 'jose';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccessTokens } from '../services/identity/src/sessions/tokens.js';
import { EligibilityService } from '../services/identity/src/eligibility/service.js';
import { startEligibility } from '../services/identity/src/eligibility/server.js';
import { register } from '../services/events/src/routes.js';
import { PollRepository, type Poll } from '../services/events/src/polls.js';
import { testCertificates } from './helpers/identity-fixtures.js';

// Real signatures and the real private session-status RPC. Repository and
// membership adapters isolate the public authentication boundary from storage.
describe('Poll routes with verified member sessions', () => {
  const groupId = randomUUID(), pollId = randomUUID(), optionId = randomUUID();
  const person = { accountId: randomUUID(), sessionId: randomUUID(), email: 'poll-member@example.test' };
  const input = { question: 'Where?', options: ['Park', 'Beach'], closesAt: '2099-01-01T00:00:00.000Z' };
  const result: Poll = {
    id: pollId, question: input.question, closesAt: input.closesAt,
    createdAt: '2026-12-24T00:00:00.000Z', state: 'open',
    options: [{ id: optionId, label: 'Park', votes: 0 }, { id: randomUUID(), label: 'Beach', votes: 0 }],
    totalVotes: 0, myOptionId: null,
  };
  const operations = [
    { method: 'POST' as const, path: '', payload: input },
    { method: 'GET' as const, path: '' },
    { method: 'GET' as const, path: '/' + pollId },
    { method: 'PUT' as const, path: '/' + pollId + '/vote', payload: { optionId } },
    { method: 'POST' as const, path: '/' + pollId + '/close' },
  ];
  let app: ReturnType<typeof Fastify>;
  let identity: Awaited<ReturnType<typeof startEligibility>>;
  let tokens: AccessTokens;
  let active = true, unavailable = false, member = true, features = true, role = 'member';
  const peer = {
    ready: async () => {},
    membership: vi.fn(async () => ({ active: member, groupFeaturesAvailable: features, role, region: 'IN' })),
  };

  beforeAll(async () => {
    const certificates = testCertificates();
    mkdirSync(resolve('.tmp'), { recursive: true });
    const directory = mkdtempSync(resolve('.tmp/poll-auth-'));
    for (const [target, source] of [['ca.pem', 'ca.pem'], ['key.pem', 'events-key.pem'], ['cert.pem', 'events.pem']]) {
      writeFileSync(join(directory, target), certificates.read(source));
    }
    identity = await startEligibility(new EligibilityService({ findBirthDate: async () => '2000-01-01', findRegion: async () => 'IN' }), {
      host: '127.0.0.1', port: 0, allowedClientFingerprint: certificates.eventsFingerprint,
      credentials: grpc.ServerCredentials.createSsl(certificates.read('ca.pem'), [{
        private_key: certificates.read('server-key.pem'), cert_chain: certificates.read('server.pem'),
      }], true),
      sessions: { active: async (userId, sessionId) => {
        if (unavailable) throw Error('Synthetic private dependency details');
        return active && userId === person.accountId && sessionId === person.sessionId;
      } },
    });
    const keys = await generateKeyPair('ES256', { extractable: true });
    const configuration = { ...keys, issuer: 'poll-test', audience: 'poll-api', keyId: randomUUID() };
    tokens = new AccessTokens(configuration);
    const publicKey = join(directory, 'public.pem');
    writeFileSync(publicKey, await exportSPKI(keys.publicKey));
    vi.stubEnv('MEMBER_JWT_PUBLIC_KEY_FILE', publicKey);
    vi.stubEnv('MEMBER_JWT_ISSUER', configuration.issuer);
    vi.stubEnv('MEMBER_JWT_AUDIENCE', configuration.audience);
    vi.stubEnv('MEMBER_JWT_KEY_ID', configuration.keyId);
    vi.stubEnv('MEMBER_IDENTITY_TARGET', 'localhost:' + identity.port);
    vi.stubEnv('MEMBER_IDENTITY_TLS_DIR', directory);
    app = Fastify();
    register(app, {} as Pool, peer);
    await app.ready();
  }, 30_000);

  beforeEach(() => {
    active = true; unavailable = false; member = true; features = true; role = 'member'; peer.membership.mockClear();
    vi.spyOn(PollRepository.prototype, 'create').mockResolvedValue(result);
    vi.spyOn(PollRepository.prototype, 'get').mockResolvedValue(result);
    vi.spyOn(PollRepository.prototype, 'list').mockResolvedValue({ items: [result] });
    vi.spyOn(PollRepository.prototype, 'vote').mockResolvedValue(result);
    vi.spyOn(PollRepository.prototype, 'close').mockResolvedValue(result);
  });
  afterEach(() => { vi.restoreAllMocks(); });
  afterAll(async () => {
    await app?.close(); identity?.server.forceShutdown(); vi.unstubAllEnvs();
  });

  it('rejects missing and forged sessions before membership or repository access on every poll operation', async () => {
    for (const operation of operations) {
      const { path, ...request } = operation;
      for (const authorization of [undefined, 'Bearer invalid']) {
        const response = await app.inject({ ...request, url: `/v1/groups/${groupId}/polls${path}`,
          headers: { ...(authorization ? { authorization } : {}), 'x-user-id': person.accountId,
            'idempotency-key': randomUUID() } });
        expect(response.statusCode, response.body).toBe(401);
      }
    }
    expect(peer.membership).not.toHaveBeenCalled();
    expect(PollRepository.prototype.create).not.toHaveBeenCalled();
    expect(PollRepository.prototype.vote).not.toHaveBeenCalled();
  });

  it('uses the signed-in actor and rechecks membership before a write retry', async () => {
    const key = randomUUID();
    const headers = { authorization: 'Bearer ' + await tokens.issue(person), 'idempotency-key': key,
      'x-user-id': randomUUID() };
    const request = { method: 'POST' as const, url: `/v1/groups/${groupId}/polls`, headers, payload: input };
    expect((await app.inject(request)).statusCode).toBe(201);
    expect(peer.membership).toHaveBeenLastCalledWith(person.accountId, groupId);
    expect(PollRepository.prototype.create).toHaveBeenCalledWith(groupId, person.accountId, key, input);
    member = false;
    expect((await app.inject(request)).statusCode).toBe(403);
    expect(PollRepository.prototype.create).toHaveBeenCalledTimes(1);
  });

  it('rejects revoked sessions on every operation and hides private dependency failures', async () => {
    const headers = { authorization: 'Bearer ' + await tokens.issue(person), 'idempotency-key': randomUUID() };
    active = false;
    for (const operation of operations) {
      const { path, ...request } = operation;
      expect((await app.inject({ ...request, url: `/v1/groups/${groupId}/polls${path}`, headers })).statusCode).toBe(401);
    }
    active = true; unavailable = true;
    const response = await app.inject({ url: `/v1/groups/${groupId}/polls`, headers });
    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain('Synthetic private dependency details');
    expect(peer.membership).not.toHaveBeenCalled();
  });
  it('checks current membership and role for closing, including forming groups', async () => {
    const headers = { authorization: 'Bearer ' + await tokens.issue(person), 'idempotency-key': randomUUID(),
      'x-user-id': randomUUID() };
    const url = `/v1/groups/${groupId}/polls/${pollId}/close`;
    features = false;
    role = 'owner';
    expect((await app.inject({ method: 'POST', url, headers })).statusCode).toBe(200);
    expect(PollRepository.prototype.close).toHaveBeenCalledWith(
      groupId, pollId, person.accountId, 'owner', headers['idempotency-key'],
    );
    member = false;
    expect((await app.inject({ method: 'POST', url, headers })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `/v1/groups/${groupId}/polls`, headers, payload: input })).statusCode).toBe(403);
    expect(PollRepository.prototype.close).toHaveBeenCalledTimes(1);
    member = true;
    role = 'invalid';
    expect((await app.inject({ method: 'POST', url, headers })).statusCode).toBe(403);
  });

  it('rejects close input and missing or invalid keys without calling storage', async () => {
    const authorization = 'Bearer ' + await tokens.issue(person);
    const url = `/v1/groups/${groupId}/polls/${pollId}/close`;
    for (const key of [undefined, 'short', 'x'.repeat(513)]) {
      expect((await app.inject({ method: 'POST', url, headers: {
        authorization, ...(key ? { 'idempotency-key': key } : {}),
      } })).statusCode).toBe(400);
    }
    const headers = { authorization, 'idempotency-key': randomUUID() };
    for (const payload of [{ actorId: randomUUID() }, [], 'wrong']) {
      expect((await app.inject({ method: 'POST', url, headers, payload })).statusCode).toBe(400);
    }
    expect((await app.inject({ method: 'POST', url: url + '?winner=spoof', headers })).statusCode).toBe(400);
    expect(PollRepository.prototype.close).not.toHaveBeenCalled();
  });

  it('allows active members in forming circles to read closed polls only while blocking create and vote', async () => {
    const headers = { authorization: 'Bearer ' + await tokens.issue(person), 'idempotency-key': randomUUID() };
    features = false;
    role = 'member';
    expect((await app.inject({ method: 'GET', url: `/v1/groups/${groupId}/polls`, headers })).statusCode).toBe(200);
    expect(PollRepository.prototype.list).toHaveBeenCalledWith(groupId, person.accountId, 25, undefined, true);
    expect((await app.inject({ method: 'GET', url: `/v1/groups/${groupId}/polls/${pollId}`, headers })).statusCode).toBe(200);
    expect(PollRepository.prototype.get).toHaveBeenCalledWith(groupId, pollId, person.accountId, true);
    expect((await app.inject({ method: 'POST', url: `/v1/groups/${groupId}/polls`, headers, payload: input })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PUT', url: `/v1/groups/${groupId}/polls/${pollId}/vote`, headers, payload: { optionId } })).statusCode).toBe(403);
    expect(PollRepository.prototype.create).not.toHaveBeenCalled();
    expect(PollRepository.prototype.vote).not.toHaveBeenCalled();
    member = false;
    expect((await app.inject({ method: 'GET', url: `/v1/groups/${groupId}/polls/${pollId}`, headers })).statusCode).toBe(403);
  });

});
