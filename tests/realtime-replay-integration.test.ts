import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { Redis } from 'ioredis';
import { credentials } from '@grpc/grpc-js';
import { beforeAll, afterAll, afterEach, describe, it, expect, vi } from 'vitest';
import { createRealtime } from '../services/realtime/src/app.js';
import { PublicActorVerifier } from '../services/realtime/src/auth.js';
import { MembershipClient } from '../services/realtime/src/membership.js';
import { TicketService, ValkeyTickets } from '../services/realtime/src/tickets.js';
import { ValkeyReplay } from '../services/realtime/src/replay.js';
import { ingestGroupEvent } from '../services/realtime/src/ingestion.js';
import { getPool } from '../services/groups/src/db.js';
import { startMembership } from '../services/groups/src/membership.js';
import { testCertificates, testTokens } from './helpers/identity-fixtures.js';
import { createWebClient } from '../packages/realtime-client/web.js';
import { createNativeClient } from '../packages/realtime-client/native.js';
import type { RealtimeClient, SocketTransport } from '../packages/realtime-client/client.js';

describe.skipIf(process.env.REPLAY_TEST !== '1')('replay/client with actual Groups RPC, Valkey and sockets', { timeout: 20_000 }, () => {
  let database: ReturnType<typeof getPool>;
  let rpc: Awaited<ReturnType<typeof startMembership>>;
  let membership: MembershipClient;
  let storage: ValkeyTickets;
  let history: ValkeyReplay;
  let raw: Redis;
  let app: ReturnType<typeof createRealtime>;
  let second: ReturnType<typeof createRealtime>;
  let address: string;
  let secondAddress: string;
  let token: string;
  let group: string;
  let tlsDirectory: string;
  const user = randomUUID();
  const clients: RealtimeClient[] = [];
  const schema = 'replay_' + randomUUID().replaceAll('-', '');

  /** Feed fixture uses an existing producer schema; no public event injection endpoint exists. */
  async function append() {
    await ingestGroupEvent(history, { id: randomUUID(), type: 'membership.changed', version: 1, source: 'groups',
      occurredAt: new Date().toISOString(), subject: group, requestId: 'fixture',
      data: { groupId: group, userId: user, action: 'joined', revision: 1 } });
  }

  /** Both platform adapters use real HTTP/socket transport; snapshot values are explicitly fixtures. */
  function client(platform: 'web' | 'mobile', origin = address) {
    let liveSocket: WebSocket;
    let tickets = 0;
    const snapshot = vi.fn(async () => ({ revision: snapshot.mock.calls.length }));
    const apply = vi.fn();
    const clear = vi.fn();
    const states: string[] = [];
    const make = platform === 'web' ? createWebClient : createNativeClient;
    const instance = make({
      actorKey: user + '/fixture-session', apiOrigin: origin, socketUrl: origin.replace('http:', 'ws:') + '/v1/realtime/socket',
      token: async () => token, snapshot, apply, clear, retryMs: 250,
      state: value => states.push(value),
      fetch: async (url, init) => {
        tickets++;
        return fetch(url, { ...init, headers: { ...init?.headers,
          ...(platform === 'web' ? { Origin: 'https://fixture.test' } : {}) } });
      },
      socket: url => { liveSocket = new WebSocket(url); return liveSocket as unknown as SocketTransport; },
    });
    clients.push(instance);
    instance.subscribe(group); instance.connect();
    return { instance, snapshot, apply, clear, states, disconnect: () => liveSocket.close(), tickets: () => tickets };
  }

  beforeAll(async () => {
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    const certificates = testCertificates();
    tlsDirectory = mkdtempSync(join(tmpdir(), 'circleup-realtime-groups-'));
    for (const [target, source] of [
      ['key.pem', 'server-key.pem'],
      ['cert.pem', 'server.pem'],
      ['ca.pem', 'ca.pem'],
    ]) {
      writeFileSync(join(tlsDirectory, target), certificates.read(source));
    }
    vi.stubEnv('GROUPS_MEMBERSHIP_TLS_DIR', tlsDirectory);
    vi.stubEnv(
      'GROUPS_MEMBERSHIP_CHECK_CLIENT_FINGERPRINTS',
      certificates.groupsFingerprint,
    );
    const url = new URL(process.env.GROUPS_TEST_URL!);
    url.searchParams.set('options', '-c search_path=' + schema);
    vi.stubEnv('DATABASE_URL', url.href);
    database = getPool();
    await database.query('CREATE SCHEMA ' + schema);
    for (const file of ['001_group_foundation', '002_invites', '003_policy_version', '004_event_outbox', '005_scoped_policy', '007_school_groups', '009_member_blocks', '010_class_location']) {
      await database.query(readFileSync('services/groups/migrations/' + file + '.sql', 'utf8'));
    }
    group = randomUUID();
    await database.query("INSERT INTO groups(id,name,region) VALUES($1,'Replay fixture','IN')", [group]);
    for (const [index, userId] of [user, randomUUID(), randomUUID()].entries()) {
      await database.query('INSERT INTO memberships(group_id,user_id,role) VALUES($1,$2,$3)', [group, userId, index ? 'member' : 'owner']);
    }
    rpc = await startMembership(0);
    membership = new MembershipClient(
      'localhost:' + rpc.port,
      credentials.createSsl(
        certificates.read('ca.pem'),
        certificates.read('groups-key.pem'),
        certificates.read('groups.pem'),
      ),
    );
    storage = new ValkeyTickets(process.env.REALTIME_TICKETS_URL!); await storage.ready();
    history = new ValkeyReplay(process.env.REALTIME_REPLAY_URL!); await history.ready();
    raw = new Redis(process.env.REALTIME_REPLAY_URL!);
    const { tokens, configuration } = await testTokens();
    token = await tokens.issue({ accountId: user, sessionId: randomUUID(), email: 'fixture@example.test' });
    const dependencies = { verifier: new PublicActorVerifier(configuration),
      tickets: new TicketService(storage, async () => false), membership, replay: history,
      pollMs: 30, webOrigin: 'https://fixture.test', ready: async () => {}, close: async () => {} };
    app = createRealtime(dependencies, true);
    second = createRealtime(dependencies, true);
    address = await app.listen({ host: '127.0.0.1', port: 0 });
    secondAddress = await second.listen({ host: '127.0.0.1', port: 0 });
  });
  afterEach(() => { for (const value of clients) value.close(); clients.length = 0; });
  afterAll(async () => {
    await app?.close(); await second?.close(); membership?.close(); storage?.close(); history?.close(); raw?.disconnect();
    rpc?.server.forceShutdown();
    if (tlsDirectory) rmSync(tlsDirectory, { recursive: true, force: true });
    if (database) { await database.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); await database.end(); }
    vi.unstubAllEnvs();
  });

  it('serves the gateway prefix and rejects the obsolete ticket route', async () => {
    expect((await app.inject({ method: 'POST', url: '/realtime/tickets' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/v1/realtime/tickets',
      headers: { authorization: 'Bearer ' + token, 'x-circleup-client': 'mobile' } })).statusCode).toBe(201);
  });
  it('uses actual Groups authorization and delivers an invalidation to web and mobile on different instances', async () => {
    const web = client('web'); const mobile = client('mobile', secondAddress);
    await vi.waitFor(() => { expect(web.states).toContain('live'); expect(mobile.states).toContain('live'); }, { timeout: 5000 });
    await append();
    await vi.waitFor(() => { expect(web.snapshot.mock.calls.length).toBeGreaterThan(1); expect(mobile.snapshot.mock.calls.length).toBeGreaterThan(1); });
    expect(web.apply).toHaveBeenCalled(); expect(mobile.apply).toHaveBeenCalled();
  });
  it('reconnects with a fresh ticket and replays a retained missed invalidation', async () => {
    const native = client('mobile');
    await vi.waitFor(() => expect(native.states).toContain('live'));
    const before = native.snapshot.mock.calls.length;
    native.disconnect(); await append();
    await vi.waitFor(() => expect(native.snapshot.mock.calls.length).toBeGreaterThan(before), { timeout: 5000 });
    expect(native.tickets()).toBeGreaterThan(1);
  });
  it('reloads both platform snapshots for a matching policy scope and ignores unrelated or older revisions', async () => {
    const organization = randomUUID();
    await database.query('UPDATE groups SET organization_id=$2 WHERE id=$1', [group, organization]);
    const event = (revision: number, id = randomUUID(), scopeId = organization) => ({
      id, type: 'policy.changed' as const, version: 1 as const, source: 'media' as const,
      occurredAt: new Date().toISOString(), subject: organization, requestId: 'scoped-policy-test',
      data: { policyId: organization, revision, scope: { type: 'organization' as const, id: scopeId } },
    });
    try {
      const web = client('web'); const mobile = client('mobile', secondAddress);
      await vi.waitFor(() => { expect(web.states).toContain('live'); expect(mobile.states).toContain('live'); });
      const before = [web.snapshot.mock.calls.length, mobile.snapshot.mock.calls.length];
      await history.recordPolicy(event(1, randomUUID(), randomUUID()));
      await new Promise(resolve => setTimeout(resolve, 150));
      expect(web.snapshot.mock.calls.length).toBe(before[0]);
      expect(mobile.snapshot.mock.calls.length).toBe(before[1]);
      const changed = event(2);
      await history.recordPolicy(changed);
      await vi.waitFor(() => {
        expect(web.snapshot.mock.calls.length).toBeGreaterThan(before[0]);
        expect(mobile.snapshot.mock.calls.length).toBeGreaterThan(before[1]);
      }, { timeout: 5000 });
      await history.recordPolicy(event(1));
      expect(await history.policyEvents('IN', organization)).toContain(changed.id);
    } finally {
      await database.query('UPDATE groups SET organization_id=NULL WHERE id=$1', [group]);
      await raw.del(`realtime:policy:media:organization:${organization}`);
    }
  });
  it('reloads the snapshot after the disconnected cursor expires in Valkey', async () => {
    const native = client('mobile');
    await vi.waitFor(() => expect(native.states).toContain('live'));
    const before = native.snapshot.mock.calls.length;
    native.states.length = 0;
    native.disconnect();
    await raw.pexpire(`realtime:replay:{${group}}`, 40);
    await vi.waitFor(() => expect(native.snapshot.mock.calls.length).toBeGreaterThan(before), { timeout: 5000 });
    expect(native.states).toContain('resyncing');
    await vi.waitFor(() => expect(native.states).toContain('live'));
  });
  it('caps retained catch-up at 500 entries before requesting an authoritative snapshot', async () => {
    const cursor = (await history.read(group)).cursor;
    // Seed with bounded producer concurrency; the scenario tests catch-up, not an unbounded write burst.
    for (let offset = 0; offset < 510; offset += 25) {
      await Promise.all(Array.from({ length: Math.min(25, 510 - offset) }, () => append()));
    }
    const response = await app.inject({ method: 'POST', url: '/v1/realtime/tickets',
      headers: { authorization: 'Bearer ' + token, 'x-circleup-client': 'mobile' } });
    expect(response.statusCode).toBe(201);
    const socket = new WebSocket(address.replace('http:', 'ws:') + '/v1/realtime/socket');
    let events = 0;
    const resync = new Promise<object>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Catch-up did not stop')), 8000);
      socket.on('message', body => {
        const value = JSON.parse(body.toString());
        if (value.type === 'authenticated') socket.send(JSON.stringify({ type: 'subscribe', groupId: group, cursor }));
        if (value.type === 'event') events++;
        if (value.type === 'resync_required') { clearTimeout(timer); resolve(value); }
      });
    });
    try {
      await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
      socket.send(JSON.stringify({ type: 'authenticate', ticket: response.json().ticket }));
      expect(await resync).toMatchObject({ code: 'SNAPSHOT_REQUIRED', groupId: group });
      expect(events).toBe(500);
    } finally { socket.terminate(); }
  });
  it('does not replay to a removed member and clears client state', async () => {
    const native = client('mobile'); await vi.waitFor(() => expect(native.states).toContain('live'));
    await database.query("UPDATE memberships SET status='removed' WHERE group_id=$1 AND user_id=$2", [group, user]);
    try {
      await vi.waitFor(() => expect(native.states).toContain('denied'), { timeout: 5000 });
      expect(native.clear).toHaveBeenCalledWith(group);
    } finally { await database.query("UPDATE memberships SET status='active' WHERE group_id=$1 AND user_id=$2", [group, user]); }
  });
});
