import { WebSocket } from 'ws';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { TOTP, Secret } from 'otpauth';
import { createNativeClient } from '../packages/realtime-client/native.js';
import type { SocketTransport } from '../packages/realtime-client/client.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { completeEnvironment } from './helpers/a05-complete.js';
import { createIdentityPool } from '../services/identity/src/registration/database.js';
import { realtimePool } from '../services/realtime/src/events/database.js';
import { OutboxRepository } from '../services/identity/src/events/repository.js';
import { OutboxPublisher } from '../services/identity/src/events/publisher.js';
import { RevocationRepository } from '../services/realtime/src/events/repository.js';
import { RevocationConsumer } from '../services/realtime/src/events/consumer.js';
import { EventStream } from '../packages/events/stream.js';

describe.skipIf(process.env.A05_FULL_TEST !== '1')('A06 actual Identity revocation to live socket', () => {
  let env: Awaited<ReturnType<typeof completeEnvironment>>;
  let identity: ReturnType<typeof createIdentityPool>;
  let realtime: ReturnType<typeof realtimePool>;
  let stream: EventStream;
  let socket: WebSocket | undefined;

  beforeAll(async () => {
    env = await completeEnvironment();
    vi.stubGlobal('fetch', env.trustedFetch);
    identity = createIdentityPool();
    realtime = realtimePool();
    stream = new EventStream(process.env.EVENTS_VALKEY_URL!);
    await stream.ready();
    await stream.group();
  }, 30_000);

  afterAll(async () => {
    socket?.terminate();
    stream?.close();
    try { await env?.close(); }
    finally {
      await Promise.all([identity?.end(), realtime?.end()]);
      vi.unstubAllGlobals();
    }
  }, 30_000);

  it('logs out through Identity, publishes/consumes the real event and closes an idle socket', async () => {
    const member = await env.nativeLogin();
    const token = await member.access();
    const headers = { Authorization: 'Bearer ' + token, 'X-CircleUp-Client': 'mobile' };
    const ticket = await env.trustedFetch(env.urls.realtime + '/v1/realtime/tickets', { method: 'POST', headers });
    expect(ticket.status).toBe(201);
    socket = new WebSocket(env.urls.realtime.replace('https:', 'wss:') + '/v1/realtime/socket', { ca: env.ca });
    const frames: { type: string; code?: string }[] = [];
    socket.on('message', data => frames.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => {
      socket!.once('open', resolve);
      socket!.once('error', reject);
    });
    socket.send(JSON.stringify({ type: 'authenticate', ticket: (await ticket.json()).ticket }));
    await vi.waitFor(() => expect(frames).toContainEqual({ type: 'authenticated' }));
    expect((await env.trustedFetch(env.urls.identity + '/v1/auth/session', { method: 'DELETE', headers })).status).toBe(204);

    const publisher = new OutboxPublisher(new OutboxRepository(identity), stream);
    const consumer = new RevocationConsumer(new RevocationRepository(realtime), stream, 'a06-acceptance', 0);
    await vi.waitFor(async () => {
      await publisher.tick();
      await consumer.tick();
      expect(socket!.readyState).toBe(WebSocket.CLOSED);
    }, { timeout: 10_000 });
    expect(frames).toContainEqual({ type: 'error', code: 'INVALID_SESSION' });
    expect((await env.trustedFetch(env.urls.realtime + '/v1/realtime/tickets', { method: 'POST', headers })).status).toBe(401);
    expect((await env.trustedFetch(env.urls.groups + '/v1/groups', { headers })).status).toBe(401);
  }, 20_000);

  it('enforces real MFA and regional policy grants, clears affected live views and audits the actual actor', async () => {
    const owner = await env.nativeLogin();
    const viewers = [await env.nativeLogin(), await env.nativeLogin()];
    const group = await env.api(owner, env.urls.groups, '/v1/groups', 'POST', { name: 'A06 policy integration' });
    expect(group.status).toBe(201);
    const groupId = group.body.id;
    const outside = await env.api(owner, env.urls.groups, '/v1/groups', 'POST', { name: 'Unrelated scope fixture' });
    expect(outside.status).toBe(201);
    const outsideId = outside.body.id;
    // Region assignment is fixture setup; all protected operations still use actual APIs.
    await env.groups.query('UPDATE groups SET region=$2 WHERE id=$1', [outsideId, 'US']);
    for (const viewer of viewers) {
      const outsideInvitation = await env.api(owner, env.urls.groups, `/v1/groups/${outsideId}/invites`, 'POST', {
        channel: 'email', email: viewer.identity!.email,
      });
      expect((await env.api(viewer, env.urls.groups, '/v1/groups/invites/response', 'POST', {
        decision: 'accept',
      }, outsideInvitation.body.link)).status).toBe(204);
      const invitation = await env.api(owner, env.urls.groups, `/v1/groups/${groupId}/invites`, 'POST', {
        channel: 'email', email: viewer.identity!.email,
      });
      expect((await env.api(viewer, env.urls.groups, '/v1/groups/invites/response', 'POST', {
        decision: 'accept',
      }, invitation.body.link)).status).toBe(204);
    }
    const secret = new Secret({ size: 20 });
    writeFileSync(env.adminGrantsFile, JSON.stringify([{
      accountId: owner.identity!.userId, secret: secret.base32,
      grants: [{ domain: 'location', type: 'region', id: 'IN' }],
    }]));
    const totp = new TOTP({ secret });
    const memberHeaders = { Authorization: 'Bearer ' + await owner.access(), 'X-CircleUp-Client': 'mobile', 'Content-Type': 'application/json' };
    const elevate = (code: string) => env.trustedFetch(env.urls.identity + '/v1/auth/admin/session', {
      method: 'POST', headers: memberHeaders, body: JSON.stringify({ code }),
    });
    const validCode = totp.generate();
    expect((await elevate(validCode === '000000' ? '111111' : '000000')).status).toBe(401);
    const racing = await Promise.all([elevate(validCode), elevate(validCode)]);
    expect(racing.map(response => response.status).sort()).toEqual([200, 401]);
    const elevation = racing.find(response => response.status === 200)!;
    expect(elevation.status).toBe(200);
    const adminToken = (await elevation.json()).accessToken;
    expect((await elevate(totp.generate())).status).toBe(401);
    const policy = '/v1/admin/policies/location';
    const edit = async (scope: object, expectedVersion: string, enabled: boolean, key = randomUUID()) => {
      return env.trustedFetch(env.urls.location + policy, {
        method: 'PUT', headers: { Authorization: 'Bearer ' + adminToken, 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify({ scope, expectedVersion, reason: 'A06 policy acceptance',
          values: { enabled, maxShareSeconds: 900, pinLifetimeSeconds: 86400 } }),
      });
    };
    expect((await edit({ type: 'global' }, 'v1', false)).status).toBe(403);
    expect((await edit({ type: 'region', id: 'US' }, 'v0', false)).status).toBe(403);
    expect((await env.trustedFetch(env.urls.groups + '/v1/admin/policies/groups?scopeType=global', {
      headers: { Authorization: 'Bearer ' + adminToken },
    })).status).toBe(403);
    const existing = await env.trustedFetch(env.urls.location + policy + '?scopeType=region&scopeId=IN', {
      headers: { Authorization: 'Bearer ' + adminToken },
    });
    const version = existing.status === 404 ? 'v0' : (await existing.json()).version;
    expect((await env.api(owner, env.urls.location, `/v1/groups/${outsideId}/location/pins`, 'POST', {
      latitude: 0, longitude: 0, label: 'Unrelated scope fixture',
    })).status).toBe(201);
    const outsideEvents = async () => (await env.locations.query(
      "SELECT count(*)::int AS n FROM location_event_outbox WHERE payload->'data'->>'groupId'=$1", [outsideId],
    )).rows[0].n;
    const beforeOutside = await outsideEvents();
    let cleared = 0;
    let applied = 0;
    const client = createNativeClient({
      actorKey: viewers[0].identity!.userId + '/a06', apiOrigin: env.urls.realtime,
      socketUrl: env.urls.realtime.replace('https:', 'wss:') + '/v1/realtime/socket',
      token: signal => viewers[0].access(signal), fetch: env.trustedFetch,
      socket: url => new WebSocket(url, { ca: env.ca }) as unknown as SocketTransport,
      snapshot: async (_group, signal) => {
        const response = await env.trustedFetch(env.urls.location + `/v1/groups/${groupId}/location`, {
          signal, headers: { Authorization: 'Bearer ' + await viewers[0].access(signal) },
        });
        if (!response.ok) throw Object.assign(new Error('Snapshot denied'), { status: response.status });
        return response.json();
      },
      apply: () => { applied++; }, clear: () => { cleared++; },
    });
    try {
      const pin = await env.api(owner, env.urls.location, `/v1/groups/${groupId}/location/pins`, 'POST', {
        latitude: 0, longitude: 0, label: 'Policy fixture position',
      });
      expect(pin.status).toBe(201);
      client.subscribe(groupId); client.connect();
      await vi.waitFor(() => expect(applied).toBeGreaterThan(0), { timeout: 10_000 });
      const before = cleared;
      const key = randomUUID();
      const scope = { type: 'region', id: 'IN' };
      const changed = await edit(scope, version, false, key);
      expect(changed.status).toBe(200);
      const next = (await changed.json()).version;
      expect((await edit(scope, version, false, key)).status).toBe(200);
      expect((await edit(scope, version, false)).status).toBe(409);
      await vi.waitFor(() => expect(cleared).toBeGreaterThan(before), { timeout: 10_000 });
      expect((await env.api(viewers[0], env.urls.location, `/v1/groups/${groupId}/location`)).status).toBe(403);
      const unaffected = await env.api(viewers[0], env.urls.location, `/v1/groups/${outsideId}/location`);
      expect(unaffected.status).toBe(200);
      expect(unaffected.body.pins).toHaveLength(1);
      expect(await outsideEvents()).toBe(beforeOutside);
      const audit = await env.locations.query('SELECT actor FROM location_audit WHERE scope=$1 AND version=$2', ['region:IN', Number(next.slice(1))]);
      expect(audit.rows).toEqual([{ actor: owner.identity!.userId }]);
      expect((await edit(scope, next, true)).status).toBe(200);
      expect((await env.trustedFetch(env.urls.identity + '/v1/auth/session', {
        method: 'DELETE', headers: { Authorization: memberHeaders.Authorization, 'X-CircleUp-Client': 'mobile' },
      })).status).toBe(204);
      expect((await env.trustedFetch(env.urls.location + policy + '?scopeType=region&scopeId=IN', {
        headers: { Authorization: 'Bearer ' + adminToken },
      })).status).toBe(401);
    } finally { client.close(); }
  }, 30_000);

  it('persists the MFA attempt limit across requests', async () => {
    const member = await env.nativeLogin();
    const secret = new Secret({ size: 20 });
    writeFileSync(env.adminGrantsFile, JSON.stringify([{
      accountId: member.identity!.userId, secret: secret.base32,
      grants: [{ domain: 'location', type: 'global' }],
    }]));
    const valid = new TOTP({ secret }).generate();
    for (let attempt = 0; attempt < 6; attempt++) {
      const response = await env.trustedFetch(env.urls.identity + '/v1/auth/admin/session', {
        method: 'POST', headers: { Authorization: 'Bearer ' + await member.access(),
          'X-CircleUp-Client': 'mobile', 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: valid === '000000' ? '111111' : '000000' }),
      });
      expect(response.status).toBe(attempt < 5 ? 401 : 429);
    }
  });
});
