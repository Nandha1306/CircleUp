import { randomUUID } from 'node:crypto';
import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { WebSocket } from 'ws';
import { generateKeyPair, SignJWT } from 'jose';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { PublicActorVerifier } from '../services/realtime/src/auth.js';
import { createRealtime } from '../services/realtime/src/app.js';
import { MembershipClient } from '../services/realtime/src/membership.js';
import { TicketService, ValkeyTickets, revocationLookup } from '../services/realtime/src/tickets.js';
import { realtimePool, migrateRealtime } from '../services/realtime/src/events/database.js';

describe.skipIf(process.env.REALTIME_TEST !== '1')('real tickets, sockets and membership RPC fixture', () => {
  let app: ReturnType<typeof createRealtime>;
  let storage: ValkeyTickets;
  let tickets: TicketService;
  let member: MembershipClient;
  let rpc: grpc.Server;
  let address: string;
  let token: string;
  let sign: (changes?: Record<string, unknown>) => Promise<string>;
  let unavailable = false;
  let stalled = false;
  let decision = { active: true, role: 1, groupFeaturesAvailable: true };
  let pool: ReturnType<typeof realtimePool>;
  let requests: { groupId: string; userId: string }[] = [];
  const userId = randomUUID();
  const sessionId = randomUUID();
  const groupId = randomUUID();
  const outsiderGroup = randomUUID();
  const sockets = new Set<WebSocket>();

  /** Queue received frames so rapid server responses cannot race the test listener. */
  async function connect() {
    const socket = new WebSocket(address.replace('http:', 'ws:') + '/v1/realtime/socket');
    sockets.add(socket);
    const frames: object[] = [];
    const waiters: ((value: object) => void)[] = [];
    socket.on('message', data => {
      const value = JSON.parse(data.toString());
      const waiter = waiters.shift();
      if (waiter) waiter(value); else frames.push(value);
    });
    const closed = new Promise<void>(resolve => socket.once('close', () => resolve()));
    await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
    return {
      socket, closed,
      next: () => frames.length ? Promise.resolve(frames.shift()) : new Promise<object>(resolve => waiters.push(resolve)),
    };
  }

  /** Issue through the actual HTTP route, then authenticate an actual socket. */
  async function authenticated() {
    const response = await app.inject({ method: 'POST', url: '/v1/realtime/tickets',
      headers: { authorization: `Bearer ${token}`, 'x-circleup-client': 'mobile' } });
    expect(response.statusCode).toBe(201);
    const connection = await connect();
    connection.socket.send(JSON.stringify({ type: 'authenticate', ticket: response.json().ticket }));
    expect(await connection.next()).toEqual({ type: 'authenticated' });
    return connection;
  }

  beforeAll(async () => {
    storage = new ValkeyTickets(process.env.REALTIME_TICKETS_URL!);
    await storage.ready();
    pool = realtimePool();
    await migrateRealtime(pool);
    rpc = new grpc.Server();
    const definition = loadSync('docs v2/internal.proto')['circleup.internal.v1.MembershipService'] as grpc.ServiceDefinition;
    rpc.addService(definition, {
      CheckMembership(call: grpc.ServerUnaryCall<{ groupId: string; userId: string }, unknown>, done: grpc.sendUnaryData<unknown>) {
        requests.push(call.request);
        if (stalled) return;
        if (unavailable) return done({ code: grpc.status.UNAVAILABLE, message: 'fixture unavailable' });
        done(null, { ...decision, revision: 3, active: decision.active && call.request.groupId === groupId,
          groupFeaturesAvailable: decision.groupFeaturesAvailable && call.request.groupId === groupId });
      },
    });
    const port = await new Promise<number>((resolve, reject) => rpc.bindAsync('127.0.0.1:0',
      grpc.ServerCredentials.createInsecure(), (error, port) => error ? reject(error) : resolve(port)));
    member = new MembershipClient(`127.0.0.1:${port}`, grpc.credentials.createInsecure());
    const keys = await generateKeyPair('ES256');
    sign = async (changes = {}) => new SignJWT({ sid: sessionId, email: 'fixture@example.test', email_verified: true, ...changes })
      .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid: 'fixture' })
      .setSubject(userId).setIssuer('fixture').setAudience('circleup').setJti(randomUUID())
      .setIssuedAt().setExpirationTime('15m').sign(keys.privateKey);
    token = await sign();
    tickets = new TicketService(storage, revocationLookup(pool));
    app = createRealtime({
      tickets, membership: member, webOrigin: 'https://example.test', handshakeMs: 200,
      verifier: new PublicActorVerifier({ publicKey: keys.publicKey, issuer: 'fixture', audience: 'circleup', keyId: 'fixture' }),
      ready: async () => {
        await storage.ready(); await member.ready();
        await pool.query('SELECT session_id FROM realtime.revoked_sessions LIMIT 0');
      },
      close: async () => { storage.close(); member.close(); },
    }, true);
    address = await app.listen({ host: '127.0.0.1', port: 0 });
  });
  afterAll(async () => {
    for (const socket of sockets) socket.terminate();
    await app?.close();
    rpc?.forceShutdown();
    if (pool) {
      await pool.query('DELETE FROM realtime.revoked_sessions WHERE session_id=$1', [sessionId]);
      await pool.end();
    }
  });

  it('atomically consumes one real Valkey ticket across concurrent connections', async () => {
    const { ticket } = await tickets.issue({ userId, sessionId, expiresAt: Date.now() + 60_000 });
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => tickets.consume(ticket)));
    expect(results.filter(value => value.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(value => value.status === 'rejected')).toHaveLength(7);
  });
  it('runs HTTP and socket auth then authorizes member subscription and cursor boundary', async () => {
    requests = [];
    const connection = await authenticated();
    connection.socket.send(JSON.stringify({ type: 'subscribe', groupId, cursor: '1-0' }));
    expect(await connection.next()).toEqual({ type: 'subscribed', groupId, revision: '3' });
    expect(await connection.next()).toEqual({ type: 'resync_required', groupId, code: 'REPLAY_UNAVAILABLE' });
    expect(requests[0]).toEqual({ groupId, userId });
    connection.socket.send(JSON.stringify({ type: 'unsubscribe', groupId }));
    expect(await connection.next()).toEqual({ type: 'unsubscribed', groupId });
  });
  it('denies outsider replay before exposing a subscription or replay result', async () => {
    const connection = await authenticated();
    connection.socket.send(JSON.stringify({ type: 'subscribe', groupId: outsiderGroup, cursor: '1-0' }));
    expect(await connection.next()).toEqual({ type: 'error', code: 'SUBSCRIPTION_DENIED' });
    await connection.closed;
  });
  it('fails closed when membership is unavailable', async () => {
    const connection = await authenticated();
    unavailable = true;
    connection.socket.send(JSON.stringify({ type: 'subscribe', groupId }));
    expect(await connection.next()).toEqual({ type: 'error', code: 'DEPENDENCY_UNAVAILABLE' });
    unavailable = false;
  });
  it('denies first-frame violations and unauthenticated timeout', async () => {
    const connection = await connect();
    connection.socket.send(JSON.stringify({ type: 'subscribe', groupId }));
    expect(await connection.next()).toEqual({ type: 'error', code: 'AUTHENTICATION_REQUIRED' });
    const idle = await connect();
    expect(await idle.next()).toEqual({ type: 'error', code: 'AUTHENTICATION_TIMEOUT' });
  });
  it('rejects repeated authentication and reused tickets on another socket', async () => {
    const { ticket } = await tickets.issue({ userId, sessionId, expiresAt: Date.now() + 60_000 });
    const first = await connect();
    first.socket.send(JSON.stringify({ type: 'authenticate', ticket }));
    expect(await first.next()).toEqual({ type: 'authenticated' });
    first.socket.send(JSON.stringify({ type: 'authenticate', ticket }));
    expect(await first.next()).toEqual({ type: 'error', code: 'ALREADY_AUTHENTICATED' });
    const second = await connect();
    second.socket.send(JSON.stringify({ type: 'authenticate', ticket }));
    expect(await second.next()).toEqual({ type: 'error', code: 'INVALID_TICKET' });
  });
  it('rejects browser context mismatch, invalid claims and known revocation', async () => {
    const headers = { authorization: `Bearer ${token}`, 'x-circleup-client': 'web', origin: 'https://evil.test' };
    expect((await app.inject({ method: 'POST', url: '/v1/realtime/tickets', headers })).statusCode).toBe(403);
    const invalid = await sign({ sid: 'invalid' });
    expect((await app.inject({ method: 'POST', url: '/v1/realtime/tickets', headers: {
      authorization: `Bearer ${invalid}`, 'x-circleup-client': 'mobile',
    } })).statusCode).toBe(401);
    await pool.query('INSERT INTO realtime.revoked_sessions VALUES($1,$2,now(),$3)', [sessionId, userId, randomUUID()]);
    expect((await app.inject({ method: 'POST', url: '/v1/realtime/tickets', headers: {
      authorization: `Bearer ${token}`, 'x-circleup-client': 'mobile',
    } })).statusCode).toBe(401);
    await pool.query('DELETE FROM realtime.revoked_sessions WHERE session_id=$1', [sessionId]);
  });
  it('accepts web bearer transport without cookies and rejects ambiguous requests', async () => {
    const headers = { authorization: `Bearer ${token}`, 'x-circleup-client': 'web', origin: 'https://example.test' };
    const response = await app.inject({ method: 'POST', url: '/v1/realtime/tickets', headers });
    expect(response.statusCode).toBe(201);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['access-control-allow-origin']).toBe('https://example.test');
    expect((await app.inject({ method: 'POST', url: '/v1/realtime/tickets', headers: { ...headers, cookie: 'circleup_access=private' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/v1/realtime/tickets?ticket=secret', headers })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/v1/realtime/tickets', headers, payload: { userId } })).statusCode).toBe(400);
  });
  it.each([
    { active: false, role: 1, groupFeaturesAvailable: true },
    { active: true, role: 0, groupFeaturesAvailable: true },
    { active: true, role: 9, groupFeaturesAvailable: true },
    { active: true, role: 1, groupFeaturesAvailable: false },
  ])('denies invalid membership decision %j', async value => {
    const { ticket } = await tickets.issue({ userId, sessionId, expiresAt: Date.now() + 60_000 });
    const connection = await connect();
    connection.socket.send(JSON.stringify({ type: 'authenticate', ticket }));
    expect(await connection.next()).toEqual({ type: 'authenticated' });
    decision = value;
    connection.socket.send(JSON.stringify({ type: 'subscribe', groupId }));
    expect(await connection.next()).toEqual({ type: 'error', code: 'SUBSCRIPTION_DENIED' });
    decision = { active: true, role: 1, groupFeaturesAvailable: true };
  });
  it('serializes authenticate and subscribe frames arriving together and accepts owner role', async () => {
    const { ticket } = await tickets.issue({ userId, sessionId, expiresAt: Date.now() + 60_000 });
    const connection = await connect();
    decision = { active: true, role: 2, groupFeaturesAvailable: true };
    connection.socket.send(JSON.stringify({ type: 'authenticate', ticket }));
    connection.socket.send(JSON.stringify({ type: 'subscribe', groupId }));
    expect(await connection.next()).toEqual({ type: 'authenticated' });
    expect(await connection.next()).toMatchObject({ type: 'subscribed', groupId });
    decision = { active: true, role: 1, groupFeaturesAvailable: true };
  });
  it('checks new revocation again on an already authenticated socket', async () => {
    const connection = await authenticated();
    await pool.query('INSERT INTO realtime.revoked_sessions VALUES($1,$2,now(),$3)', [sessionId, userId, randomUUID()]);
    connection.socket.send(JSON.stringify({ type: 'subscribe', groupId }));
    expect(await connection.next()).toEqual({ type: 'error', code: 'INVALID_SESSION' });
    await pool.query('DELETE FROM realtime.revoked_sessions WHERE session_id=$1', [sessionId]);
  });
  it('closes on malformed, binary and oversized frames', async () => {
    for (const body of ['{', Buffer.from('binary'), 'x'.repeat(5000)]) {
      const connection = await connect();
      connection.socket.send(body);
      await connection.closed;
    }
  });
  it('honors the membership deadline and denies without creating a subscription', async () => {
    const { ticket } = await tickets.issue({ userId, sessionId, expiresAt: Date.now() + 60_000 });
    const connection = await connect();
    connection.socket.send(JSON.stringify({ type: 'authenticate', ticket }));
    expect(await connection.next()).toEqual({ type: 'authenticated' });
    stalled = true;
    connection.socket.send(JSON.stringify({ type: 'subscribe', groupId }));
    expect(await connection.next()).toEqual({ type: 'error', code: 'DEPENDENCY_UNAVAILABLE' });
    stalled = false;
  });
  it('closes an authenticated socket at its original access expiry', async () => {
    const { ticket } = await tickets.issue({ userId, sessionId, expiresAt: Date.now() + 300 });
    const connection = await connect();
    connection.socket.send(JSON.stringify({ type: 'authenticate', ticket }));
    expect(await connection.next()).toEqual({ type: 'authenticated' });
    expect(await connection.next()).toEqual({ type: 'error', code: 'INVALID_SESSION' });
  });
  it('reports readiness and graceful shutdown closes active sockets', async () => {
    expect((await app.inject('/readyz')).statusCode).toBe(200);
    const connection = await connect();
    await app.close();
    await connection.closed;
  });
});
