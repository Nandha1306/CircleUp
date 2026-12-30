import * as grpc from '@grpc/grpc-js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EventCalls } from '../services/events/src/calls.js';
import { startControl, type EventCall, type StartEventCallRequest } from '../services/calls/src/control.js';
import { fail } from '../services/calls/src/errors.js';
import { controlTlsDirectory } from './helpers/call-control.js';
import { testCertificates } from './helpers/identity-fixtures.js';

describe('Events Calls client', () => {
  let certificates: ReturnType<typeof testCertificates>;
  let startRequest: (request: StartEventCallRequest) => Promise<EventCall>;
  let server: Awaited<ReturnType<typeof startControl>>;
  let deniedServer: Awaited<ReturnType<typeof startControl>>;
  let client: EventCalls;
  let deniedClient: EventCalls;

  /** Write the Events caller certificate where the client can load its private TLS files. */
  function eventsTls() {
    const directory = mkdtempSync(join(tmpdir(), 'circleup-events-calls-'));

    writeFileSync(join(directory, 'ca.pem'), certificates.read('ca.pem'));
    writeFileSync(join(directory, 'cert.pem'), certificates.read('events.pem'));
    writeFileSync(join(directory, 'key.pem'), certificates.read('events-key.pem'));

    return {
      caPath: join(directory, 'ca.pem'),
      certPath: join(directory, 'cert.pem'),
      keyPath: join(directory, 'key.pem'),
    };
  }

  beforeAll(async () => {
    certificates = testCertificates();
    startRequest = async () => ({ callId: '00000000-0000-4000-8000-000000000001', expiresAtUnixMs: 1_800_000_000_123 });
    const tlsDirectory = controlTlsDirectory(certificates);
    const config = {
      host: '127.0.0.1',
      port: 0,
      tlsDirectory,
      eventsFingerprint: certificates.eventsFingerprint,
    };
    server = await startControl(request => startRequest(request), config);
    client = new EventCalls(`localhost:${server.port}`, eventsTls());

    deniedServer = await startControl(async () => ({ callId: 'unused', expiresAtUnixMs: 1 }), {
      ...config,
      port: 0,
      eventsFingerprint: '00:'.repeat(31) + '00',
    });
    deniedClient = new EventCalls(`localhost:${deniedServer.port}`, eventsTls());
  }, 30_000);

  afterAll(() => {
    client?.close();
    deniedClient?.close();
    server?.close();
    deniedServer?.close();
  });

  /** Build a valid private request to keep each test focused on the Calls reply. */
  function request(): StartEventCallRequest {
    return {
      groupId: '00000000-0000-4000-8000-000000000002',
      eventId: '00000000-0000-4000-8000-000000000003',
      actorId: '00000000-0000-4000-8000-000000000004',
      idempotencyKey: 'event-call-test-key',
      video: false,
    };
  }

  it('returns a call and ISO expiration time', async () => {
    await expect(client.start(request())).resolves.toEqual({
      callId: '00000000-0000-4000-8000-000000000001',
      expiresAt: new Date(1_800_000_000_123).toISOString(),
    });
  });

  it.each([
    [grpc.status.ALREADY_EXISTS, 'CALL_ALREADY_ACTIVE', 'call_already_active'],
    [grpc.status.FAILED_PRECONDITION, 'IDEMPOTENCY_CONFLICT', 'idempotency_conflict'],
    [grpc.status.PERMISSION_DENIED, 'MEMBERSHIP_REQUIRED', 'denied'],
    [grpc.status.PERMISSION_DENIED, 'CALLS_DISABLED', 'denied'],
    [grpc.status.NOT_FOUND, 'UNKNOWN_GROUP', 'unknown_group'],
    [grpc.status.UNAVAILABLE, 'DEPENDENCY_UNAVAILABLE', 'calls_unavailable'],
  ])('maps gRPC %i %s', async (status, message, expected) => {
    const statusCode = status === grpc.status.ALREADY_EXISTS || status === grpc.status.FAILED_PRECONDITION ? 409 :
      status === grpc.status.PERMISSION_DENIED ? 403 : status === grpc.status.NOT_FOUND ? 404 : 503;

    startRequest = async () => {
      throw fail(statusCode, message);
    };

    await expect(client.start(request())).rejects.toThrow(expected);
  });

  it('maps an Events fingerprint mismatch to an unavailable dependency', async () => {
    await expect(deniedClient.start(request())).rejects.toThrow('calls_misconfigured');
  });
});
