import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { localCertificates } from '../scripts/local/certificates.js';

const database = vi.hoisted(() => ({ query: vi.fn() }));

vi.mock('../services/groups/src/db.js', () => ({ getPool: () => database }));

import { startMembership } from '../services/groups/src/membership.js';

type MemberPage = { userIds: string[]; nextPageToken: string };
type MemberRequest = { groupId: string; pageSize: number; pageToken: string };

const service = loadSync('docs v2/internal.proto')[
  'circleup.internal.v1.MembershipService'
] as grpc.ServiceDefinition;
const memberList = service.ListEligibleGroupMembers as grpc.MethodDefinition<
  MemberRequest,
  MemberPage
>;
const schoolContext = service.GetSchoolExpenseContext as grpc.MethodDefinition<
  { groupId: string; userId: string },
  { authorized: boolean; students?: unknown[] }
>;

function requestSchool(client: grpc.Client, groupId: string, userId: string) {
  return new Promise<{ authorized: boolean; students?: unknown[] }>((resolve, reject) => {
    client.makeUnaryRequest(
      schoolContext.path,
      schoolContext.requestSerialize,
      schoolContext.responseDeserialize,
      { groupId, userId },
      { deadline: Date.now() + 2000 },
      (error, value) => error ? reject(error) : resolve(value!),
    );
  });
}

function requestMembers(client: grpc.Client, groupId: string) {
  return new Promise<MemberPage>((resolve, reject) => {
    client.makeUnaryRequest(
      memberList.path,
      memberList.requestSerialize,
      memberList.responseDeserialize,
      { groupId, pageSize: 1, pageToken: '' },
      { deadline: Date.now() + 1200 },
      (error, value) => (error ? reject(error) : resolve(value!)),
    );
  });
}

it('requires a valid member-list allowlist and authorizes only its mTLS certificate', async () => {
  const fixtureDirectory = mkdtempSync(join(tmpdir(), 'circleup-groups-member-rpc-'));
  const servers: grpc.Server[] = [];
  const clients: grpc.Client[] = [];
  const groupId = randomUUID();
  const memberId = randomUUID();

  try {
    const certificates = localCertificates(fixtureDirectory);
    const channelOptions = { 'grpc.ssl_target_name_override': 'localhost' };

    writeFileSync(join(fixtureDirectory, 'key.pem'), certificates.read('server-key.pem'));
    writeFileSync(join(fixtureDirectory, 'cert.pem'), certificates.read('server.pem'));

    function client(port: number, name: 'events' | 'notifications' | 'other') {
      const result = new grpc.Client(
        `127.0.0.1:${port}`,
        grpc.credentials.createSsl(
          certificates.read('ca.pem'),
          certificates.read(`${name}-key.pem`),
          certificates.read(`${name}.pem`),
        ),
        channelOptions,
      );
      clients.push(result);
      return result;
    }

    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('GROUPS_MEMBERSHIP_TLS_DIR', fixtureDirectory);
    vi.stubEnv('GROUPS_SCHOOL_EXPENSE_CLIENT_FINGERPRINTS', 'malformed');
    await expect(startMembership(0)).rejects.toThrow(
      'Invalid school-expense client certificate fingerprint configuration',
    );
    vi.stubEnv('GROUPS_SCHOOL_EXPENSE_CLIENT_FINGERPRINTS', '');
    vi.stubEnv(
      'GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS',
      certificates.eventsFingerprint + ',malformed',
    );

    await expect(startMembership(0)).rejects.toThrow(
      'Invalid member-list client certificate fingerprint configuration',
    );

    vi.stubEnv('GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS', '');
    const closedServer = await startMembership(0);
    servers.push(closedServer.server);
    const closedClient = client(closedServer.port, 'events');
    await expect(requestSchool(closedClient, groupId, memberId)).rejects.toMatchObject({
      code: grpc.status.PERMISSION_DENIED,
    });
    await expect(requestMembers(closedClient, groupId)).rejects.toMatchObject({
      code: grpc.status.PERMISSION_DENIED,
    });

    vi.stubEnv(
      'GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS',
      [
        certificates.eventsFingerprint,
        certificates.notificationsFingerprint,
      ].join(','),
    );
    vi.stubEnv('GROUPS_SCHOOL_EXPENSE_CLIENT_FINGERPRINTS', certificates.eventsFingerprint);
    const allowedServer = await startMembership(0);
    servers.push(allowedServer.server);
    const authorizedClient = client(allowedServer.port, 'events');
    const notificationsClient = client(allowedServer.port, 'notifications');
    const unauthorizedClient = client(allowedServer.port, 'other');

    await expect(requestSchool(unauthorizedClient, groupId, memberId)).rejects.toMatchObject({
      code: grpc.status.PERMISSION_DENIED,
    });
    await expect(requestSchool(authorizedClient, 'bad-id', memberId)).rejects.toMatchObject({
      code: grpc.status.INVALID_ARGUMENT,
    });
    database.query.mockResolvedValueOnce({ rows: [] });
    await expect(requestSchool(authorizedClient, groupId, memberId)).resolves.toMatchObject({
      authorized: false,
    });
    database.query.mockClear();

    database.query.mockResolvedValue({
      rows: [{ eligible: true, userId: memberId }],
    });

    await expect(requestMembers(authorizedClient, groupId)).resolves.toEqual({
      userIds: [memberId],
      nextPageToken: '',
    });
    await expect(requestMembers(notificationsClient, groupId)).resolves.toEqual({
      userIds: [memberId],
      nextPageToken: '',
    });
    expect(database.query).toHaveBeenCalledTimes(2);

    await expect(requestMembers(unauthorizedClient, groupId)).rejects.toMatchObject({
      code: grpc.status.PERMISSION_DENIED,
    });
    expect(database.query).toHaveBeenCalledTimes(2);
  } finally {
    clients.forEach(client => client.close());
    servers.forEach(server => server.forceShutdown());
    vi.unstubAllEnvs();
    database.query.mockReset();
    rmSync(fixtureDirectory, { recursive: true, force: true });
  }
}, 20_000);
