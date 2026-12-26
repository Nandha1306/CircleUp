import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { localCertificates } from '../scripts/local/certificates.js';
import { startArrivalRpc } from '../services/location/src/arrival-rpc.js';

type CheckRequest = {
  eventId: string;
  groupId: string;
  shareId: string;
  alertId: string;
  arrivingUserId: string;
};
type CheckResponse = { current: boolean };

const method = (
  loadSync('docs v2/internal.proto')['circleup.internal.v1.LocationArrivalService'] as
    grpc.ServiceDefinition
).CheckArrivalEventCurrent as grpc.MethodDefinition<CheckRequest, CheckResponse>;

const eventId = '00000000-0000-4000-8000-000000000101';
const groupId = '00000000-0000-4000-8000-000000000102';
const shareId = '00000000-0000-4000-8000-000000000103';
const alertId = eventId;
const arrivingUserId = '00000000-0000-4000-8000-000000000104';

function invoke(client: grpc.Client, request: CheckRequest) {
  return new Promise<CheckResponse>((resolve, reject) => {
    client.makeUnaryRequest(
      method.path,
      method.requestSerialize,
      method.responseDeserialize,
      request,
      { deadline: Date.now() + 1500 },
      (error, value) => (error ? reject(error) : resolve(value!)),
    );
  });
}

it('requires the authorized mTLS workload and supports a controlled certificate rotation', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'circleup-location-arrival-rpc-'));
  const certificates = localCertificates(directory);
  const currentCheck = vi.fn(async () => true);
  const servers: grpc.Server[] = [];
  const clients: grpc.Client[] = [];

  try {
    for (const [target, source] of [
      ['key.pem', 'server-key.pem'],
      ['cert.pem', 'server.pem'],
      ['ca.pem', 'ca.pem'],
    ]) {
      writeFileSync(join(directory, target), certificates.read(source));
    }

    const client = (
      port: number,
      name?: 'notifications' | 'location' | 'other',
    ) => {
      const result = new grpc.Client(
        `127.0.0.1:${port}`,
        grpc.credentials.createSsl(
          certificates.read('ca.pem'),
          name ? certificates.read(`${name}-key.pem`) : undefined,
          name ? certificates.read(`${name}.pem`) : undefined,
        ),
        { 'grpc.ssl_target_name_override': 'localhost' },
      );
      clients.push(result);
      return result;
    };

    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('LOCATION_ARRIVAL_TLS_DIR', directory);
    vi.stubEnv(
      'LOCATION_ARRIVAL_CHECK_CURRENT_CLIENT_FINGERPRINTS',
      certificates.notificationsFingerprint + ',malformed',
    );
    await expect(startArrivalRpc(currentCheck, 0)).rejects.toThrow(
      'Invalid LOCATION_ARRIVAL_CHECK_CURRENT_CLIENT_FINGERPRINTS configuration',
    );

    vi.stubEnv('LOCATION_ARRIVAL_CHECK_CURRENT_CLIENT_FINGERPRINTS', '');
    const closedServer = await startArrivalRpc(currentCheck, 0);
    servers.push(closedServer.server);
    const closedClient = client(closedServer.port, 'notifications');
    const request = { eventId, groupId, shareId, alertId, arrivingUserId };
    await expect(invoke(closedClient, request)).rejects.toMatchObject({
      code: grpc.status.PERMISSION_DENIED,
    });
    expect(currentCheck).not.toHaveBeenCalled();

    vi.stubEnv(
      'LOCATION_ARRIVAL_CHECK_CURRENT_CLIENT_FINGERPRINTS',
      certificates.notificationsFingerprint,
    );
    const firstServer = await startArrivalRpc(currentCheck, 0);
    servers.push(firstServer.server);

    const allowed = client(firstServer.port, 'notifications');
    const sameCaDenied = client(firstServer.port, 'other');
    const noCertificate = client(firstServer.port);
    await expect(invoke(allowed, request)).resolves.toEqual({ current: true });
    expect(currentCheck).toHaveBeenCalledWith({
      id: eventId,
      data: { groupId, shareId, alertId, arrivedUserId: arrivingUserId },
    });
    await expect(invoke(sameCaDenied, request)).rejects.toMatchObject({
      code: grpc.status.PERMISSION_DENIED,
    });
    expect(currentCheck).toHaveBeenCalledTimes(1);
    await expect(invoke(noCertificate, request)).rejects.toThrow();
    expect(currentCheck).toHaveBeenCalledTimes(1);

    vi.stubEnv(
      'LOCATION_ARRIVAL_CHECK_CURRENT_CLIENT_FINGERPRINTS',
      certificates.locationFingerprint,
    );
    const rotatedServer = await startArrivalRpc(currentCheck, 0);
    servers.push(rotatedServer.server);
    const retiredCertificate = client(rotatedServer.port, 'notifications');
    const replacementCertificate = client(rotatedServer.port, 'location');

    await expect(invoke(retiredCertificate, request)).rejects.toMatchObject({
      code: grpc.status.PERMISSION_DENIED,
    });
    await expect(invoke(replacementCertificate, request)).resolves.toEqual({
      current: true,
    });
  } finally {
    clients.forEach(client => client.close());
    servers.forEach(server => server.forceShutdown());
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);

it('validates every RPC identifier and maps database failures to UNAVAILABLE', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'circleup-location-arrival-rpc-'));
  const certificates = localCertificates(directory);
  const currentCheck = vi.fn(async () => true);
  let server: grpc.Server | undefined;
  let port = 0;
  const clients: grpc.Client[] = [];

  try {
    for (const [target, source] of [
      ['key.pem', 'server-key.pem'],
      ['cert.pem', 'server.pem'],
      ['ca.pem', 'ca.pem'],
    ]) {
      writeFileSync(join(directory, target), certificates.read(source));
    }

    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('LOCATION_ARRIVAL_TLS_DIR', directory);
    vi.stubEnv(
      'LOCATION_ARRIVAL_CHECK_CURRENT_CLIENT_FINGERPRINTS',
      certificates.notificationsFingerprint,
    );
    const started = await startArrivalRpc(currentCheck, 0);
    server = started.server;
    port = started.port;

    const client = new grpc.Client(
      `127.0.0.1:${port}`,
      grpc.credentials.createSsl(
        certificates.read('ca.pem'),
        certificates.read('notifications-key.pem'),
        certificates.read('notifications.pem'),
      ),
      { 'grpc.ssl_target_name_override': 'localhost' },
    );
    clients.push(client);

    const request = { eventId, groupId, shareId, alertId, arrivingUserId };
    for (const field of [
      'eventId',
      'groupId',
      'shareId',
      'alertId',
      'arrivingUserId',
    ] as const) {
      await expect(
        invoke(client, { ...request, [field]: 'not-a-uuid' }),
      ).rejects.toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
    }
    expect(currentCheck).not.toHaveBeenCalled();

    currentCheck.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(invoke(client, request)).rejects.toMatchObject({
      code: grpc.status.UNAVAILABLE,
    });
  } finally {
    clients.forEach(client => client.close());
    server?.forceShutdown();
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);
