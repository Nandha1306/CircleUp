import { status } from '@grpc/grpc-js';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { controlConfig, startControl, type StartEventCallRequest } from '../services/calls/src/control.js';
import { fail } from '../services/calls/src/errors.js';
import { askControl, controlTlsDirectory, type Certificates } from './helpers/call-control.js';
import { testCertificates } from './helpers/identity-fixtures.js';

/** Make a valid request, with optional changes for boundary checks. */
const request = (changes: Partial<StartEventCallRequest> = {}): StartEventCallRequest => ({
  groupId: randomUUID(),
  eventId: randomUUID(),
  actorId: randomUUID(),
  idempotencyKey: randomUUID(),
  video: true,
  ...changes,
});

describe('private call control server', () => {
  const start = vi.fn();
  let certificates: Certificates;
  let server: Awaited<ReturnType<typeof startControl>>;

  beforeAll(async () => {
    certificates = testCertificates();
    server = await startControl(start, {
      host: '127.0.0.1',
      port: 0,
      tlsDirectory: controlTlsDirectory(certificates),
      eventsFingerprint: certificates.eventsFingerprint,
    });
  }, 30_000);

  beforeEach(() => {
    start.mockReset().mockResolvedValue({ callId: 'call-one', expiresAtUnixMs: 1_800_000_000_123 });
  });

  afterAll(() => server?.close());

  it('starts a call for the Events certificate', async () => {
    const wanted = request();

    expect(await askControl(certificates, server.port, wanted)).toEqual({
      status: status.OK,
      callId: 'call-one',
      expiresAtUnixMs: 1_800_000_000_123,
    });
    expect(start).toHaveBeenCalledWith(wanted);
  });

  it('refuses another service and a caller without a certificate', async () => {
    expect((await askControl(certificates, server.port, request(), 'other')).status).toBe(status.PERMISSION_DENIED);
    expect((await askControl(certificates, server.port, request(), 'none')).status).not.toBe(status.OK);
    expect(start).not.toHaveBeenCalled();
  }, 20_000);

  it.each([
    ['a bad group id', { groupId: 'group' }],
    ['a missing event id', { eventId: '' }],
    ['a bad actor id', { actorId: '1' }],
    ['a short retry key', { idempotencyKey: 'short' }],
    ['a long retry key', { idempotencyKey: 'k'.repeat(513) }],
  ])('refuses %s', async (_name, changes) => {
    expect((await askControl(certificates, server.port, request(changes))).status).toBe(status.INVALID_ARGUMENT);
    expect(start).not.toHaveBeenCalled();
  });

  it.each([
    [403, 'MEMBERSHIP_REQUIRED', status.PERMISSION_DENIED],
    [404, 'UNKNOWN_GROUP', status.NOT_FOUND],
    [409, 'CALL_ALREADY_ACTIVE', status.ALREADY_EXISTS],
    [409, 'IDEMPOTENCY_CONFLICT', status.FAILED_PRECONDITION],
    [503, 'DEPENDENCY_UNAVAILABLE', status.UNAVAILABLE],
  ])('reports %i %s', async (statusCode, code, expected) => {
    start.mockImplementation(async () => fail(statusCode, code));

    expect(await askControl(certificates, server.port, request())).toEqual({ status: expected, message: code });
  });

  it('hides the text of an unexpected error', async () => {
    start.mockRejectedValue(new Error('password=secret'));

    expect(await askControl(certificates, server.port, request())).toEqual({
      status: status.UNAVAILABLE,
      message: 'DEPENDENCY_UNAVAILABLE',
    });
  });
});

describe('call control settings', () => {
  const valid = Array(32).fill('AB').join(':');

  afterEach(() => vi.unstubAllEnvs());

  it('stays off without the Events fingerprint', () => {
    vi.stubEnv('CALLS_CONTROL_EVENTS_FINGERPRINT', '');

    expect(controlConfig()).toBeUndefined();
  });

  it('uses port 9109 and refuses broken settings', () => {
    vi.stubEnv('CALLS_CONTROL_EVENTS_FINGERPRINT', valid);
    expect(controlConfig()).toMatchObject({ port: 9109, eventsFingerprint: valid });

    vi.stubEnv('CALLS_CONTROL_PORT', 'nine');
    expect(controlConfig).toThrow('CALLS_CONTROL_PORT');

    vi.stubEnv('CALLS_CONTROL_EVENTS_FINGERPRINT', 'AB:CD');
    expect(controlConfig).toThrow('CALLS_CONTROL_EVENTS_FINGERPRINT');
  });
});
