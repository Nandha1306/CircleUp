import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { completeEnvironment } from './helpers/a05-complete.js';
import { MemberSession } from '../packages/member-ui/session.js';
import { Secret, TOTP } from 'otpauth';

describe.skipIf(process.env.A06_GATEWAY_TEST !== '1')('A06 APISIX to actual mTLS providers', () => {
  let env: Awaited<ReturnType<typeof completeEnvironment>>;
  let origin: string;
  let running = false;
  const container = 'circleup-a06-gateway-' + randomUUID();
  const sockets: WebSocket[] = [];
  const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  beforeAll(async () => {
    vi.stubEnv('CIRCLEUP_LOCAL_MTLS', '1');
    env = await completeEnvironment();
    vi.stubGlobal('fetch', env.trustedFetch);
    const directory = mkdtempSync(resolve('.tmp/a06-gateway-'));
    const spec = JSON.parse(readFileSync('docs v2/openapi.json', 'utf8'));
    const byPort: Record<number, keyof typeof env.urls> = { 8101: 'identity', 8102: 'groups', 8104: 'realtime', 8105: 'location' };
    const routes = [];
    for (const [path, operations] of Object.entries(spec.paths)) {
      for (const [method, operation] of Object.entries(operations as Record<string, { 'x-upstream-port': number; operationId: string }>)) {
        const service = byPort[operation['x-upstream-port']];
        if (service) routes.push({ id: operation.operationId, uri: '/v1' + path.replace(/\{(\w+)\}/g, ':$1'),
          methods: [method.toUpperCase()], upstream_id: service, enable_websocket: service === 'realtime' });
      }
    }
    writeFileSync(join(directory, 'apisix.yaml'), JSON.stringify({
      routes,
      upstreams: Object.entries(env.urls).map(([id, url]) => ({
        id, type: 'roundrobin', scheme: 'https', pass_host: 'rewrite', upstream_host: 'localhost',
        nodes: { ['host.docker.internal:' + new URL(url).port]: 1 },
        tls: { client_cert: env.clientTls.cert.toString(), client_key: env.clientTls.key.toString() },
      })),
      ssls: [{ id: 'edge', snis: ['localhost'], cert: readFileSync(join(env.tls, 'cert.pem'), 'utf8'),
        key: readFileSync(join(env.tls, 'key.pem'), 'utf8') }],
    }) + '\n#END\n');
    docker('run', '--detach', '--name', container, '--publish', '127.0.0.1::9443',
      '--add-host', 'host.docker.internal:host-gateway',
      '--mount', `type=bind,source=${resolve('gateway/config.yaml')},target=/usr/local/apisix/conf/config.yaml,readonly`,
      '--mount', `type=bind,source=${join(directory, 'apisix.yaml')},target=/usr/local/apisix/conf/apisix.yaml,readonly`,
      '--mount', `type=bind,source=${join(env.tls, 'ca.pem')},target=/run/tls/ca.pem,readonly`, 'apache/apisix:3.14.1-debian');
    running = true;
    origin = 'https://localhost:' + docker('port', container, '9443/tcp').split(':').at(-1);
    await vi.waitFor(async () => {
      const response = await env.trustedFetch(origin + '/v1/auth/otp/request', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'gateway-ready@example.test' }),
      });
      expect(response.status).toBe(202);
    }, { timeout: 30_000, interval: 1000 });
  }, 60_000);

  afterAll(async () => {
    for (const socket of sockets) socket.terminate();
    if (running) docker('rm', '--force', container);
    try { await env?.close(); }
    finally { vi.unstubAllGlobals(); vi.unstubAllEnvs(); }
  }, 30_000);

  it('logs in through HTTPS, uses WSS tickets and denies a removed viewer through actual owners', async () => {
    const owner = new MemberSession({ origin, platform: 'mobile', changed: () => {} });
    const email = randomUUID() + '@example.test';
    await owner.request(email);
    await owner.verify(email, env.mailbox.read(email).at(-1)!.code, {
      displayName: 'Gateway member', dateOfBirth: '2000-01-01', region: 'IN', consentVersion: 'v1',
    });
    const secret = new Secret({ size: 20 });
    writeFileSync(env.adminGrantsFile, JSON.stringify([{
      accountId: owner.identity!.userId, secret: secret.base32,
      grants: [{ domain: 'location', type: 'region', id: 'IN' },
        { domain: 'identity', type: 'global' }, { domain: 'groups', type: 'global' }],
    }]));
    const elevation = await env.trustedFetch(origin + '/v1/auth/admin/session', {
      method: 'POST', headers: { Authorization: 'Bearer ' + await owner.access(),
        'X-CircleUp-Client': 'mobile', 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: new TOTP({ secret }).generate() }),
    });
    expect(elevation.status).toBe(200);
    const adminToken = (await elevation.json()).accessToken;
    const organization = randomUUID();
    const policyPath = origin + '/v1/admin/policies/identity';
    const scope = { type: 'organization', id: organization };
    const query = '?scopeType=organization&scopeId=' + organization;
    const auth = { Authorization: 'Bearer ' + adminToken };
    const loaded = await env.trustedFetch(policyPath + query, { headers: auth });
    expect(loaded.status).toBe(200);
    const initial = await loaded.json();
    const etag = loaded.headers.get('etag')!;
    expect((await env.trustedFetch(policyPath + query, {
      headers: { ...auth, 'If-None-Match': etag },
    })).status).toBe(304);
    expect((await env.trustedFetch(policyPath + query, {
      headers: { 'If-None-Match': etag },
    })).status).toBe(401);
    const put = (version: string, min: number) => env.trustedFetch(policyPath, {
      method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json',
        'Idempotency-Key': randomUUID(), 'If-Match': '"' + version + '"' },
      body: JSON.stringify({ scope, expectedVersion: version, reason: 'Gateway test',
        values: { registrationAgeMin: min, registrationAgeMax: 90 } }),
    });
    const updated = await put(initial.version, 20);
    expect(updated.status).toBe(200);
    const first = await updated.json();
    expect((await put(initial.version, 21)).status).toBe(412);
    const next = await put(first.version, 22);
    expect(next.status).toBe(200);
    const second = await next.json();
    const history = await env.trustedFetch(policyPath + '/history' + query, { headers: auth });
    expect(history.status).toBe(200);
    expect((await history.json()).items).toHaveLength(2);
    const restored = await env.trustedFetch(policyPath + '/rollback', {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ scope, version: first.version, expectedVersion: second.version, reason: 'Restore' }),
    });
    expect(restored.status).toBe(200);
    expect((await restored.json()).values).toEqual(first.values);
    const resolved = await env.trustedFetch(policyPath + '/resolve?region=IN&organization=' + organization, { headers: auth });
    expect(resolved.status).toBe(200);
    expect((await resolved.json()).ageMin).toBe(20);
    for (const domain of ['groups', 'location'] as const) {
      const scoped = domain === 'groups' ? scope : { type: 'region', id: 'IN' };
      const policyQuery = '?scopeType=' + scoped.type + '&scopeId=' + scoped.id;
      const path = origin + '/v1/admin/policies/' + domain;
      const response = await env.trustedFetch(path + policyQuery, { headers: auth });
      expect(response.status).toBe(200);
      const initial = await response.json();
      expect((await env.trustedFetch(path + policyQuery, {
        headers: { ...auth, 'If-None-Match': response.headers.get('etag')! },
      })).status).toBe(304);
      const save = (version: string) => env.trustedFetch(path, {
        method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json',
          'Idempotency-Key': randomUUID(), 'If-Match': '"' + version + '"' },
        body: JSON.stringify({ scope: scoped, expectedVersion: version,
          values: initial.values, reason: 'Gateway owner coverage' }),
      });
      const first = await save(initial.version);
      expect(first.status).toBe(200);
      const previous = await first.json();
      expect((await save(initial.version)).status).toBe(412);
      const second = await save(previous.version);
      expect(second.status).toBe(200);
      const current = await second.json();
      const audit = await env.trustedFetch(path + '/history' + policyQuery, { headers: auth });
      expect(audit.status).toBe(200);
      expect((await audit.json()).items.length).toBeGreaterThanOrEqual(2);
      const rollback = await env.trustedFetch(path + '/rollback', {
        method: 'POST', headers: { ...auth, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
        body: JSON.stringify({ scope: scoped, version: previous.version,
          expectedVersion: current.version, reason: 'Gateway restore' }),
      });
      expect(rollback.status).toBe(200);
      expect((await rollback.json()).values).toEqual(initial.values);
    }
    expect((await env.trustedFetch(origin + '/v1/admin/policies/location?scopeType=global', {
      headers: { Authorization: 'Bearer ' + adminToken },
    })).status).toBe(403);
    const viewer = await env.nativeLogin();
    const third = await env.nativeLogin();
    const group = await env.api(owner, origin, '/v1/groups', 'POST', { name: 'A06 gateway integration' });
    expect(group.status).toBe(201);
    const groupId = group.body.id;
    for (const participant of [viewer, third]) {
      const invitation = await env.api(owner, origin, `/v1/groups/${groupId}/invites`, 'POST', {
        channel: 'email', email: participant.identity!.email,
      });
      expect(invitation.status).toBe(201);
      expect((await env.api(participant, origin, '/v1/groups/invites/response', 'POST', {
        decision: 'accept',
      }, invitation.body.link)).status).toBe(204);
    }
    const headers = { Authorization: 'Bearer ' + await viewer.access(), 'X-CircleUp-Client': 'mobile' };
    const issued = await env.trustedFetch(origin + '/v1/realtime/tickets', { method: 'POST', headers });
    expect(issued.status).toBe(201);
    const socket = new WebSocket(origin.replace('https:', 'wss:') + '/v1/realtime/socket', { ca: env.ca });
    sockets.push(socket);
    const frames: { type: string; code?: string; kind?: string }[] = [];
    socket.on('message', data => frames.push(JSON.parse(data.toString())));
    await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
    socket.send(JSON.stringify({ type: 'authenticate', ticket: (await issued.json()).ticket }));
    await vi.waitFor(() => expect(frames).toContainEqual({ type: 'authenticated' }));
    socket.send(JSON.stringify({ type: 'subscribe', groupId }));
    await vi.waitFor(() => expect(frames.some(frame => frame.type === 'ready'), JSON.stringify(frames)).toBe(true),
      { timeout: 10_000 });
    const read = origin + `/v1/groups/${groupId}`;
    const snapshot = await env.trustedFetch(read, { headers });
    expect(snapshot.status).toBe(200);
    expect((await env.trustedFetch(read, { headers: { ...headers,
      'If-None-Match': snapshot.headers.get('etag')! } })).status).toBe(304);
    const locationPath = origin + '/v1/admin/policies/location';
    const location = await (await env.trustedFetch(locationPath + '?scopeType=region&scopeId=IN', { headers: auth })).json();
    const beforeEvents = frames.filter(frame => frame.kind === 'snapshot.changed').length;
    expect((await env.trustedFetch(locationPath, {
      method: 'PUT', headers: { ...auth, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ scope: location.scope, expectedVersion: location.version,
        values: location.values, reason: 'Live policy invalidation' }),
    })).status).toBe(200);
    await vi.waitFor(() => expect(frames.filter(frame => frame.kind === 'snapshot.changed').length)
      .toBeGreaterThan(beforeEvents), { timeout: 5000 });
    expect((await env.api(viewer, origin, `/v1/groups/${groupId}/location`)).status).toBe(200);
    expect((await env.api(owner, origin, `/v1/groups/${groupId}/members/${viewer.identity!.userId}`, 'DELETE')).status).toBe(204);
    await vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.CLOSED));
    expect(frames).toContainEqual({ type: 'error', code: 'SUBSCRIPTION_DENIED' });
    expect((await env.api(viewer, origin, `/v1/groups/${groupId}/location`)).status).toBe(403);
    await owner.logout();
    expect((await env.trustedFetch(policyPath + query, { headers: auth })).status).toBe(401);
    expect((await env.trustedFetch(origin + '/v1/admin/policies/location?scopeType=region&scopeId=IN', {
      headers: { Authorization: 'Bearer ' + adminToken },
    })).status).toBe(401);
  }, 30_000);
});
