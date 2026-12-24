import { status } from '@grpc/grpc-js';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrateDomain } from '../packages/events/domain-migrate.js';
import { createService } from '../packages/server/index.js';
import type { LiveKit } from '../services/calls/src/livekit.js';
import type { Membership } from '../services/calls/src/membership.js';
import { register } from '../services/calls/src/routes.js';
import { askControl, controlTlsDirectory, type Certificates } from './helpers/call-control.js';
import { testCertificates } from './helpers/identity-fixtures.js';

/** Find a port that is free right now. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise(resolve => server.close(resolve));

  return port;
}

describe.skipIf(!process.env.CALLS_TEST_URL)('event calls on PostgreSQL', () => {
  const schema = 'test_' + randomUUID().replaceAll('-', '');
  const outsider = randomUUID();
  const createRoom = vi.fn();
  let certificates: Certificates;
  let port: number;
  let db: pg.Pool;
  let app: FastifyInstance;

  // Only room creation matters here; the other LiveKit work has its own tests.
  const rooms = { createRoom } as unknown as LiveKit;
  const membership: Membership = {
    /** Everyone belongs to every group except one outsider. */
    check: async (_groupId, userId) => ({
      active: userId !== outsider,
      role: 1,
      groupFeaturesAvailable: true,
      region: 'IN',
    }),
    /** Nothing to release. */
    close() {},
  };

  const wanted = () => ({
    groupId: randomUUID(),
    eventId: randomUUID(),
    actorId: randomUUID(),
    idempotencyKey: randomUUID(),
    video: true,
  });

  /** Read every call stored for one group. */
  const calls = async (groupId: string) =>
    (await db.query('SELECT id,mode,status,started_by FROM calls WHERE group_id=$1', [groupId])).rows;

  beforeAll(async () => {
    const url = new URL(process.env.CALLS_TEST_URL!);
    url.searchParams.set('options', '-c search_path=' + schema);
    db = new pg.Pool({ connectionString: url.href });
    await db.query('CREATE SCHEMA ' + schema);
    vi.stubEnv('CALLS_DATABASE_NAME', (await db.query('SELECT current_database() AS n')).rows[0].n);
    await migrateDomain(db, 'calls');

    certificates = testCertificates();
    port = await freePort();
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('CALLS_DATABASE_URL', url.href);
    vi.stubEnv('CALLS_CONTROL_PORT', String(port));
    vi.stubEnv('CALLS_CONTROL_TLS_DIR', controlTlsDirectory(certificates));
    vi.stubEnv('CALLS_CONTROL_EVENTS_FINGERPRINT', certificates.eventsFingerprint);
    app = createService('calls', instance => register(instance, { liveKit: rooms, membership, sweepMs: 0 }));
    await app.ready();
  }, 30_000);

  // The braces matter: Vitest would run a returned mock again as cleanup.
  beforeEach(() => {
    createRoom.mockReset().mockResolvedValue(undefined);
  });

  afterAll(async () => {
    await app?.close();
    await db?.query('DROP SCHEMA ' + schema + ' CASCADE');
    await db?.end();
    vi.unstubAllEnvs();
  });

  it('starts a ringing call as the named member', async () => {
    const request = wanted();
    const reply = await askControl(certificates, port, request);

    expect(reply.status).toBe(status.OK);
    expect(reply.expiresAtUnixMs).toBeGreaterThan(Date.now());
    expect(await calls(request.groupId)).toEqual([
      { id: reply.callId, mode: 'video', status: 'ringing', started_by: request.actorId },
    ]);
    expect(createRoom).toHaveBeenCalledTimes(1);

    const events = await db.query(
      `SELECT payload->>'type' AS type FROM call_event_outbox WHERE payload->'data'->>'callId'=$1`,
      [reply.callId],
    );
    expect(events.rows).toEqual([{ type: 'call.ringing' }]);
  });

  it('refuses a person outside the group', async () => {
    const request = { ...wanted(), actorId: outsider };

    expect((await askControl(certificates, port, request)).status).toBe(status.PERMISSION_DENIED);
    expect(await calls(request.groupId)).toEqual([]);
  });

  it('returns the same call for a retry and refuses a changed one', async () => {
    const request = wanted();
    const first = await askControl(certificates, port, request);

    expect(await askControl(certificates, port, request)).toEqual(first);
    expect((await askControl(certificates, port, { ...request, video: false })).status)
      .toBe(status.FAILED_PRECONDITION);
    expect(await calls(request.groupId)).toHaveLength(1);
  });

  it('does not mix up two events that use the same retry key', async () => {
    const request = wanted();
    await askControl(certificates, port, request);

    // Without the event id in the key, this would wrongly return the first call.
    expect((await askControl(certificates, port, { ...request, eventId: randomUUID() })).status)
      .toBe(status.ALREADY_EXISTS);
  });

  it('creates one call when two events start together', async () => {
    const request = wanted();
    const replies = await Promise.all([
      askControl(certificates, port, request),
      askControl(certificates, port, { ...request, eventId: randomUUID(), actorId: randomUUID() }),
    ]);

    expect(replies.map(reply => reply.status).sort()).toEqual([status.OK, status.ALREADY_EXISTS]);
    expect(await calls(request.groupId)).toHaveLength(1);
  });

  it('keeps no call when the room cannot be created', async () => {
    createRoom.mockRejectedValue(new Error('down'));
    const request = wanted();

    expect((await askControl(certificates, port, request)).status).toBe(status.UNAVAILABLE);
    expect(await calls(request.groupId)).toEqual([]);
  });
});
