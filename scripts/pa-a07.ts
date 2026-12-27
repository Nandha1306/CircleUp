// Run the actual local services in an isolated schema. Never use a shared group
// or change the developer's normal capacity settings for this experiment.
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { createService } from '../packages/server/index.js';
import { getPool } from '../services/groups/src/db.js';
import { startMembership } from '../services/groups/src/membership.js';
import { register as groups } from '../services/groups/src/routes.js';
import { register as location } from '../services/location/src/routes.js';
import { localCertificates } from './local/certificates.js';
import assert from 'node:assert/strict';

async function main() {
  const schema = 'pa07_' + randomUUID().replaceAll('-', '');
  const url = new URL(process.env.GROUPS_TEST_URL || 'postgres://missing');
  if (!['localhost', '127.0.0.1'].includes(url.hostname))
    throw Error('Set GROUPS_TEST_URL to a local PostgreSQL test database');
  url.searchParams.set('options', '-c search_path=' + schema);
  Object.assign(process.env, {
    DATABASE_URL: url.href,
    LOCATION_DATABASE_URL: url.href,
    CIRCLEUP_LOCAL: '1',
    NODE_ENV: 'test',
  });
  const tlsDirectory = mkdtempSync(join(tmpdir(), 'circleup-pa07-'));
  const certificates = localCertificates(tlsDirectory);
  const locationTls = join(tlsDirectory, 'location');
  mkdirSync(locationTls);
  for (const [target, source] of [
    ['key.pem', 'server-key.pem'],
    ['cert.pem', 'server.pem'],
    ['ca.pem', 'ca.pem'],
  ]) {
    writeFileSync(join(tlsDirectory, target), certificates.read(source));
  }
  for (const [target, source] of [
    ['key.pem', 'location-key.pem'],
    ['cert.pem', 'location.pem'],
    ['ca.pem', 'ca.pem'],
  ]) {
    writeFileSync(join(locationTls, target), certificates.read(source));
  }
  Object.assign(process.env, {
    GROUPS_MEMBERSHIP_TLS_DIR: tlsDirectory,
    GROUPS_MEMBERSHIP_CHECK_CLIENT_FINGERPRINTS: certificates.locationFingerprint,
    LOCATION_GROUPS_TLS_DIR: locationTls,
  });
  const db = getPool();
  const group = createService('groups', groups);
  const rpc = await startMembership(0);
  process.env.LOCATION_GROUPS_PORT = String(rpc.port);
  const loc = createService('location', location);
  let web: Awaited<ReturnType<typeof createServer>> | undefined;

  async function request(path: string, body?: object, user = 1, token = '') {
    return group.inject({
      method: body ? 'POST' : 'GET',
      url: '/v1/groups' + path,
      headers: {
        authorization: 'Bearer local-' + user,
        'invite-token': token,
        'idempotency-key': randomUUID(),
      },
      payload: body,
    });
  }
  async function setPolicy(groupMin: number, groupMax: number) {
    const headers = { authorization: 'Bearer local-1', 'idempotency-key': randomUUID() };
    const current = (await group.inject({ url: '/v1/admin/policies/groups?scopeType=global', headers })).json();
    const result = await group.inject({ method: 'PUT', url: '/v1/admin/policies/groups', headers,
      payload: { scope: { type: 'global' }, expectedVersion: current.version,
        values: { ...current.values, groupMin, groupMax }, reason: 'Isolated concurrency fixture' } });
    if (result.statusCode !== 200) throw new Error('Cannot configure regression policy');
  }
  try {
    await db.query('CREATE SCHEMA ' + schema);
    for (const file of [
      'groups/migrations/001_group_foundation',
      'groups/migrations/002_invites',
      'groups/migrations/003_policy_version',
      'groups/migrations/004_event_outbox',
      'groups/migrations/005_scoped_policy',
      'groups/migrations/007_school_groups',
      'groups/migrations/009_member_blocks',
      'groups/migrations/010_class_location',
      'location/migrations/001_location',
      'location/migrations/002_organization_scope',
      'location/migrations/003_event_outbox',
      'location/migrations/004_policy_history',
    ]) {
      await db.query(readFileSync('services/' + file + '.sql', 'utf8'));
    }
    // Two eligible accounts compete for one seat using eight distinct invitations.
    // A separate replay of the winner must be harmless.
    await setPolicy(2, 2);
    for (let i = 0; i < 20; i++) {
      const id = (await request('', { name: 'Race ' + i })).json().id;
      const tokens = await Promise.all(
        Array.from(
          { length: 8 },
          async () =>
            (await request('/' + id + '/invites', { channel: 'link' }))
              .json()
              .link.split('#')[1],
        ),
      );
      const join = (k: number) =>
        request(
          '/invites/response',
          { decision: 'accept' },
          2 + (k % 2),
          tokens[k],
        );
      const codes = (await Promise.all(tokens.map((_, k) => join(k)))).map(
        (r) => r.statusCode,
      );
      assert.equal(codes.filter((c) => c === 204).length, 1);
      assert.equal(codes.filter((c) => c === 409).length, 7);
      assert.equal((await join(codes.indexOf(204))).statusCode, 204);
      assert.equal(
        (await request('/' + id + '/members')).json().items.length,
        2,
      );
    }
    console.log(
      '20 bursts passed. 20 accepts, 140 conflicts, 20 safe retries.',
    );
    await setPolicy(3, 20);
    // The demo clients use fixed loopback ports. Refuse occupied ports.
    await group.listen({ port: 8102, host: '127.0.0.1' });
    await loc.listen({ port: 8105, host: '127.0.0.1' });
    web = await createServer({
      root: 'apps/web',
      optimizeDeps: { include: ['react/jsx-dev-runtime'] },
      server: { host: '127.0.0.1', port: 5173, strictPort: true },
    });
    await web.listen();
    const child = spawn(
      process.env.PA07_PYTHON || 'python',
      ['scripts/pa-a07.py'],
      { stdio: 'inherit' },
    );
    const [code] = await once(child, 'exit');
    assert.equal(
      code,
      0,
      'Browser trial failed. Keep the failed run in the report.',
    );
  } finally {
    await web?.close();
    await loc.close();
    await group.close();
    rpc.server.forceShutdown();
    await db.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    await db.end();
    rmSync(tlsDirectory, { recursive: true, force: true });
  }
}
void main();
