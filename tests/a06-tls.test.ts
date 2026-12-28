import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:https';
import * as grpc from '@grpc/grpc-js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { testCertificates } from './helpers/identity-fixtures.js';
import { startMembership } from '../services/groups/src/membership.js';
import { MembershipClient } from '../services/realtime/src/membership.js';
import { createRealtime } from '../services/realtime/src/app.js';
import { TicketService } from '../services/realtime/src/tickets.js';
import { startEligibility } from '../services/identity/src/eligibility/server.js';
import { EligibilityService } from '../services/identity/src/eligibility/service.js';
import { SessionStatusClient } from '../packages/member-auth/session-status.js';
import { randomUUID } from 'node:crypto';

describe('A06 private TLS boundaries with actual listeners', () => {
  let certificates: ReturnType<typeof testCertificates>;
  let rpc: Awaited<ReturnType<typeof startMembership>>;
  let app: ReturnType<typeof createRealtime>;
  let port: number;
  let identity: Awaited<ReturnType<typeof startEligibility>>;

  beforeAll(async () => {
    certificates = testCertificates();
    const directory = mkdtempSync(join(tmpdir(), 'circleup-a06-tls-'));
    for (const [target, source] of [['key.pem', 'server-key.pem'], ['cert.pem', 'server.pem'], ['ca.pem', 'ca.pem']]) {
      writeFileSync(join(directory, target), certificates.read(source));
    }
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('GROUPS_MEMBERSHIP_TLS_DIR', directory);
    vi.stubEnv(
      'GROUPS_MEMBERSHIP_CHECK_CLIENT_FINGERPRINTS',
      certificates.groupsFingerprint,
    );
    vi.stubEnv('REALTIME_TLS_DIR', directory);
    rpc = await startMembership(0);
    identity = await startEligibility(new EligibilityService({ findBirthDate: async () => '2000-01-01', findRegion: async () => 'IN' }), {
      host: '127.0.0.1', port: 0, allowedClientFingerprint: certificates.groupsFingerprint,
      credentials: grpc.ServerCredentials.createSsl(certificates.read('ca.pem'), [{
        private_key: certificates.read('server-key.pem'), cert_chain: certificates.read('server.pem'),
      }], true),
      sessions: { active: async () => true },
    });
    const tickets = new TicketService({
      ready: async () => {}, close: () => {}, save: async () => false, take: async () => undefined,
    }, async () => false);
    app = createRealtime({
      tickets, verifier: { verify: async () => { throw new Error('No fixture credentials'); } },
      membership: { check: async () => { throw new Error('Unused'); }, ready: async () => {}, close: () => {} },
      webOrigin: 'https://fixture.test', ready: async () => {}, close: async () => {},
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    port = (app.server.address() as { port: number }).port;
  }, 30_000);

  afterAll(async () => {
    rpc?.server.forceShutdown();
    identity?.server.forceShutdown();
    await app?.close();
    vi.unstubAllEnvs();
  });

  function https(client: boolean, servername = 'localhost', clientCertificates = certificates) {
    return new Promise<number>((resolve, reject) => {
      const call = request({
        hostname: '127.0.0.1', port, path: '/healthz', servername,
        ca: certificates.read('ca.pem'),
        ...(client ? { key: clientCertificates.read('groups-key.pem'), cert: clientCertificates.read('groups.pem') } : {}),
      }, response => { response.resume(); resolve(response.statusCode!); });
      call.setTimeout(2000, () => call.destroy(new Error('TLS request timeout')));
      call.on('error', reject);
      call.end();
    });
  }

  it('accepts a trusted mTLS caller on the production Realtime listener', async () => {
    expect(await https(true)).toBe(200);
  });

  it('rejects missing client credentials and a mismatched service hostname', async () => {
    await expect(https(false)).rejects.toThrow();
    await expect(https(true, 'wrong-service.invalid')).rejects.toThrow();
  });

  it('rejects a client certificate issued by another CA', async () => {
    const untrusted = testCertificates();
    await expect(https(true, 'localhost', untrusted)).rejects.toThrow();
  }, 20_000);

  it('connects the actual Realtime membership client to the actual Groups mTLS listener', async () => {
    const client = new MembershipClient(`localhost:${rpc.port}`, grpc.credentials.createSsl(
      certificates.read('ca.pem'), certificates.read('groups-key.pem'), certificates.read('groups.pem'),
    ));
    try { await expect(client.ready()).resolves.toBeUndefined(); }
    finally { client.close(); }
  });

  it('rejects a Groups RPC caller without its client certificate', async () => {
    const client = new MembershipClient(`localhost:${rpc.port}`, grpc.credentials.createSsl(certificates.read('ca.pem')));
    try { await expect(client.ready()).rejects.toThrow(); }
    finally { client.close(); }
  });

  it('authorizes the session-status workload, not merely any certificate signed by its CA', async () => {
    const make = (name: string) => new SessionStatusClient('localhost:' + identity.port, grpc.credentials.createSsl(
      certificates.read('ca.pem'), certificates.read(name + '-key.pem'), certificates.read(name + '.pem'),
    ));
    const allowed = make('groups');
    const denied = make('other');
    try {
      await expect(allowed.check(randomUUID(), randomUUID())).resolves.toBeUndefined();
      await expect(denied.check(randomUUID(), randomUUID())).rejects.toMatchObject({ status: 503 });
    } finally { allowed.close(); denied.close(); }
  });
});
