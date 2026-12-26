import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { localCertificates } from '../scripts/local/certificates.js';

const database = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../services/groups/src/db.js', () => ({ getPool: () => database }));

import { startMembership } from '../services/groups/src/membership.js';
import { startArrivalRpc } from '../services/location/src/arrival-rpc.js';
import {
  fanoutArrivalEvent,
  listEligibleGroupMembers,
} from '../services/notifications/src/arrival.js';
import type { LocationArrivalEvent } from '../packages/events/contract.js';

const uuid = () => randomUUID();
const locationMethod = (
  loadSync('docs v2/internal.proto')['circleup.internal.v1.LocationArrivalService'] as
    grpc.ServiceDefinition
).CheckArrivalEventCurrent as grpc.MethodDefinition<
  { eventId: string; groupId: string; shareId: string; alertId: string; arrivingUserId: string },
  { current: boolean }
>;
const membershipMethod = (
  loadSync('docs v2/internal.proto')['circleup.internal.v1.MembershipService'] as
    grpc.ServiceDefinition
).ListEligibleGroupMembers as grpc.MethodDefinition<
  {
    groupId: string;
    pageSize: number;
    pageToken: string;
  },
  {
    userIds: string[];
    nextPageToken: string;
  }
>;

function rpc<TRequest, TResponse>(
  client: grpc.Client,
  method: grpc.MethodDefinition<TRequest, TResponse>,
  request: TRequest,
) {
  return new Promise<TResponse>((resolve, reject) => {
    client.makeUnaryRequest(
      method.path,
      method.requestSerialize,
      method.responseDeserialize,
      request,
      { deadline: Date.now() + 1500 },
      (error, value) => error ? reject(error) : resolve(value!),
    );
  });
}

function copyCertificate(
  directory: string,
  target: string,
  source: string,
  certificates: ReturnType<typeof localCertificates>,
) {
  writeFileSync(join(directory, target), certificates.read(source));
}

afterEach(() => {
  vi.unstubAllEnvs();
  database.query.mockReset();
});

it('fans out across real mTLS RPCs with explicit synthetic fixture statuses', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'circleup-arrival-readiness-'));
  const notificationsDirectory = join(directory, 'notifications');
  mkdirSync(notificationsDirectory);
  const certificates = localCertificates(directory);
  const servers: grpc.Server[] = [];
  const clients: grpc.Client[] = [];
  const groupId = uuid();
  const arrivingUserId = uuid();
  const recipients = [uuid(), uuid()];
  const eventId = uuid();
  const event: LocationArrivalEvent = {
    id: eventId,
    type: 'location.arrival',
    version: 1,
    source: 'location',
    occurredAt: new Date().toISOString(),
    subject: eventId,
    requestId: 'arrival-readiness-fixture',
    data: {
      groupId,
      shareId: uuid(),
      alertId: eventId,
      arrivedUserId: arrivingUserId,
    },
  };
  const membership = new Map<string, boolean>([
    [arrivingUserId, true],
    ...recipients.map(id => [id, true] as const),
  ]);
  const accountActive = new Map<string, boolean>([
    [arrivingUserId, true],
    ...recipients.map(id => [id, true] as const),
  ]);
  const locationCurrent = vi.fn<(reference: unknown) => Promise<boolean>>(async () => true);

  try {
    for (const [target, source] of [
      ['key.pem', 'server-key.pem'], ['cert.pem', 'server.pem'], ['ca.pem', 'ca.pem'],
    ]) {
      copyCertificate(directory, target, source, certificates);
    }
    copyCertificate(notificationsDirectory, 'key.pem', 'notifications-key.pem', certificates);
    copyCertificate(notificationsDirectory, 'cert.pem', 'notifications.pem', certificates);
    copyCertificate(notificationsDirectory, 'ca.pem', 'ca.pem', certificates);
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('GROUPS_MEMBERSHIP_TLS_DIR', directory);
    vi.stubEnv('LOCATION_ARRIVAL_TLS_DIR', directory);
    vi.stubEnv('NOTIFICATIONS_GROUPS_TLS_DIR', notificationsDirectory);
    vi.stubEnv('NOTIFICATIONS_GROUPS_TARGET', '127.0.0.1:1');
    vi.stubEnv(
      'GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS',
      certificates.notificationsFingerprint,
    );
    vi.stubEnv(
      'GROUPS_MEMBERSHIP_CHECK_CLIENT_FINGERPRINTS',
      certificates.locationFingerprint,
    );
    vi.stubEnv('GROUPS_SCHOOL_EXPENSE_CLIENT_FINGERPRINTS', '');
    vi.stubEnv(
      'LOCATION_ARRIVAL_CHECK_CURRENT_CLIENT_FINGERPRINTS',
      certificates.notificationsFingerprint,
    );

    database.query.mockImplementation(async (query: string) => ({
      rows: query.includes('WITH eligible_group')
        ? [...membership.entries()]
          .filter(([, active]) => active)
          .map(([userId]) => ({ eligible: true, userId }))
        : [],
    }));
    const groups = await startMembership(0);
    servers.push(groups.server);
    vi.stubEnv('NOTIFICATIONS_GROUPS_TARGET', `localhost:${groups.port}`);

    const location = await startArrivalRpc(reference => locationCurrent(reference), 0);
    servers.push(location.server);
    const notificationsClient = new grpc.Client(
      `localhost:${location.port}`,
      grpc.credentials.createSsl(
        certificates.read('ca.pem'),
        certificates.read('notifications-key.pem'),
        certificates.read('notifications.pem'),
      ),
      { 'grpc.ssl_target_name_override': 'localhost' },
    );
    clients.push(notificationsClient);

    const isCurrent = async (value: LocationArrivalEvent, userId: string) => {
      const result = await rpc(notificationsClient, locationMethod, {
        eventId: value.id,
        groupId: value.data.groupId,
        shareId: value.data.shareId,
        alertId: value.data.alertId,
        arrivingUserId: value.data.arrivedUserId,
      });
      return result.current && membership.get(userId) === true && accountActive.get(userId) === true;
    };
    const inserted = new Set<string>();
    const insertInbox = vi.fn(async (recipientId: string) => {
      const key = `${event.id}:${recipientId}`;
      if (inserted.has(key)) return false;
      inserted.add(key);
      return true;
    });
    let removeRecipientAfterCandidateList = false;
    const adapters = {
      listEligibleGroupMembers: async (id: string) => {
        const candidates = await listEligibleGroupMembers(id);
        if (removeRecipientAfterCandidateList) {
          removeRecipientAfterCandidateList = false;
          membership.set(recipients[1], false);
        }
        return candidates;
      },
      isCurrent,
      isMuted: async () => false,
      insertInbox,
    };

    expect(await fanoutArrivalEvent(event, adapters)).toBe(2);
    expect(insertInbox.mock.calls.map(([id]) => id)).toEqual(recipients);

    // Each transition starts with an empty inbox fixture, so suppression is visible directly.
    inserted.clear();
    insertInbox.mockClear();
    accountActive.set(recipients[0], false);
    expect(await fanoutArrivalEvent(event, adapters)).toBe(1);
    expect(insertInbox.mock.calls.map(([id]) => id)).toEqual([recipients[1]]);
    expect(inserted.has(`${event.id}:${recipients[0]}`)).toBe(false);

    inserted.clear();
    insertInbox.mockClear();
    accountActive.set(recipients[0], true);
    accountActive.set(arrivingUserId, false);
    expect(await fanoutArrivalEvent(event, adapters)).toBe(0);
    expect(insertInbox).not.toHaveBeenCalled();
    accountActive.set(arrivingUserId, true);

    // These false replies model consent withdrawal and Location share-session expiry.
    inserted.clear();
    insertInbox.mockClear();
    locationCurrent.mockResolvedValueOnce(false);
    expect(await fanoutArrivalEvent(event, adapters)).toBe(0);
    expect(insertInbox).not.toHaveBeenCalled();

    inserted.clear();
    insertInbox.mockClear();
    locationCurrent.mockResolvedValueOnce(false);
    expect(await fanoutArrivalEvent(event, adapters)).toBe(0);
    expect(insertInbox).not.toHaveBeenCalled();

    // Simulate membership loss after Groups returned its candidate list but before insertion.
    inserted.clear();
    insertInbox.mockClear();
    accountActive.set(recipients[0], true);
    removeRecipientAfterCandidateList = true;
    expect(await fanoutArrivalEvent(event, adapters)).toBe(1);
    expect(insertInbox.mock.calls.map(([id]) => id)).toEqual([recipients[0]]);
    expect(inserted.has(`${event.id}:${recipients[1]}`)).toBe(false);

    // Three failed Groups RPC attempts abort this delivery; redelivery succeeds.
    let groupsFailuresRemaining = 3;
    const originalQuery = database.query.getMockImplementation();
    database.query.mockImplementation(async (query: string, values?: unknown[]) => {
      if (query.includes('WITH eligible_group') && groupsFailuresRemaining > 0) {
        groupsFailuresRemaining--;
        throw new Error('synthetic Groups database outage');
      }
      return await originalQuery!(query, values);
    });
    inserted.clear();
    insertInbox.mockClear();
    membership.set(recipients[1], true);
    await expect(fanoutArrivalEvent(event, adapters)).rejects.toBeTruthy();
    expect(insertInbox).not.toHaveBeenCalled();
    expect(await fanoutArrivalEvent(event, adapters)).toBe(2);

    // A Location RPC outage also aborts; the next delivery recovers.
    inserted.clear();
    insertInbox.mockClear();
    locationCurrent.mockRejectedValueOnce(new Error('synthetic Location outage'));
    await expect(fanoutArrivalEvent(event, adapters)).rejects.toBeTruthy();
    expect(insertInbox).not.toHaveBeenCalled();
    expect(await fanoutArrivalEvent(event, adapters)).toBe(2);

    // Partial insert then redelivery uses this fixture's event/recipient unique-key set.
    inserted.clear();
    insertInbox.mockClear();
    membership.set(recipients[1], true);
    let failSecondInsert = true;
    insertInbox.mockImplementation(async recipientId => {
      if (failSecondInsert && recipientId === recipients[1]) {
        failSecondInsert = false;
        throw new Error('synthetic partial inbox write failure');
      }
      const key = `${event.id}:${recipientId}`;
      if (inserted.has(key)) return false;
      inserted.add(key);
      return true;
    });
    await expect(fanoutArrivalEvent(event, adapters)).rejects.toThrow('synthetic partial inbox write failure');
    expect(inserted.has(`${event.id}:${recipients[0]}`)).toBe(true);
    expect(await fanoutArrivalEvent(event, adapters)).toBe(1);
    expect(inserted.size).toBe(2);
    expect(await fanoutArrivalEvent(event, adapters)).toBe(0);
  } finally {
    clients.forEach(client => client.close());
    servers.forEach(server => server.forceShutdown());
    vi.unstubAllEnvs();
    database.query.mockReset();
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);

it('denies unapproved workloads at both RPC boundaries without invoking handlers', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'circleup-arrival-auth-'));
  const certificates = localCertificates(directory);
  const servers: grpc.Server[] = [];
  const clients: grpc.Client[] = [];
  const currentCheck = vi.fn(async () => true);

  try {
    for (const [target, source] of [
      ['key.pem', 'server-key.pem'], ['cert.pem', 'server.pem'], ['ca.pem', 'ca.pem'],
    ]) copyCertificate(directory, target, source, certificates);
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('GROUPS_MEMBERSHIP_TLS_DIR', directory);
    vi.stubEnv('LOCATION_ARRIVAL_TLS_DIR', directory);
    vi.stubEnv('GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS', certificates.notificationsFingerprint);
    vi.stubEnv('GROUPS_MEMBERSHIP_CHECK_CLIENT_FINGERPRINTS', '');
    vi.stubEnv('GROUPS_SCHOOL_EXPENSE_CLIENT_FINGERPRINTS', '');
    vi.stubEnv('LOCATION_ARRIVAL_CHECK_CURRENT_CLIENT_FINGERPRINTS', certificates.notificationsFingerprint);
    database.query.mockResolvedValue({ rows: [] });
    const groups = await startMembership(0);
    const location = await startArrivalRpc(currentCheck, 0);
    servers.push(groups.server, location.server);

    const client = (port: number, name: 'location' | 'other') => {
      const result = new grpc.Client(
        `localhost:${port}`,
        grpc.credentials.createSsl(
          certificates.read('ca.pem'),
          certificates.read(`${name}-key.pem`),
          certificates.read(`${name}.pem`),
        ),
        { 'grpc.ssl_target_name_override': 'localhost' },
      );
      clients.push(result);
      return result;
    };
    const notAllowed = client(groups.port, 'other');
    await expect(rpc(notAllowed, membershipMethod, { groupId: uuid(), pageSize: 20, pageToken: '' }))
      .rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
    const unauthorizedLocation = client(location.port, 'other');
    await expect(rpc(unauthorizedLocation, locationMethod, {
      eventId: uuid(), groupId: uuid(), shareId: uuid(), alertId: uuid(), arrivingUserId: uuid(),
    })).rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
    expect(database.query).not.toHaveBeenCalled();
    expect(currentCheck).not.toHaveBeenCalled();
  } finally {
    clients.forEach(client => client.close());
    servers.forEach(server => server.forceShutdown());
    vi.unstubAllEnvs();
    database.query.mockReset();
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);
