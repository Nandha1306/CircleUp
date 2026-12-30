import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { localCertificates } from '../scripts/local/certificates';
import { startEligibility } from '../services/identity/src/eligibility/server';
import { EligibilityService } from '../services/identity/src/eligibility/service';
import { createGuardianClient } from '../services/expenses/src/guardians';
import { GuardianService } from '../services/identity/src/guardians/service';
import { IdentityActivityGrpc } from '../services/notifications/src/identity-activity-grpc';
import type { GuardianRepository, NamedLink } from '../services/identity/src/guardians/repository';

it('lists only active parents of this underage child without exposing private account data', async () => {
  const childId = randomUUID();
  const parentId = randomUUID();
  const base: NamedLink = {
    id: randomUUID(), childId, guardianEmail: 'private-parent@example.test',
    guardianId: parentId, status: 'ACTIVE', createdAt: new Date('2026-12-01'),
    expiresAt: new Date('2026-12-08'), childName: 'Synthetic child',
    childEmail: 'private-child@example.test', childBirthDate: '2011-01-01',
    guardianName: 'Synthetic parent',
  };
  const account = { id: childId, email: base.childEmail, dateOfBirth: '2011-01-01' };
  const openLinksFor = vi.fn(async () => ({ account, links: [
    base,
    { ...base, guardianId: randomUUID(), status: 'PENDING' as const },
    { ...base, guardianId: randomUUID(), status: 'WITHDRAWN' as const },
    { ...base, childId: randomUUID(), guardianId: randomUUID() },
    { ...base, guardianId: null },
  ] }));
  const service = new GuardianService(
    { openLinksFor } as unknown as GuardianRepository,
    () => Date.parse('2026-12-26T00:00:00Z'),
  );
  const listed = await service.parents(childId);
  expect(listed).toEqual([{ id: parentId, displayName: 'Synthetic parent' }]);
  expect(JSON.stringify(listed)).not.toContain('private-');
  account.dateOfBirth = '2000-01-01';
  await expect(service.parents(childId)).resolves.toEqual([]);
});

it('authorizes the Expenses workload for guardian lookups without granting profile or session access', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'parent-payment-rpc-'));
  const clients: grpc.Client[] = [];
  let server: grpc.Server | undefined;
  let adapter: ReturnType<typeof createGuardianClient> | undefined;
  let activityIdentity: IdentityActivityGrpc | undefined;
  const childId = randomUUID();
  const parentId = randomUUID();
  const parents = vi.fn(async () => [{ id: parentId, displayName: 'Synthetic parent' }]);
  const isGuardian = vi.fn(async (guardian: string, child: string) => guardian === parentId && child === childId);
  const displayNames = vi.fn(async () => []);

  try {
    const cert = localCertificates(directory);
    const options = {
      host: '127.0.0.1', port: 0,
      allowedClientFingerprint: cert.groupsFingerprint,
      // A distinct service certificate exercises the additional Expenses permission.
      guardianClientFingerprints: [cert.notificationsFingerprint],
      notificationProfileFingerprints: [cert.notificationsFingerprint],
      credentials: grpc.ServerCredentials.createSsl(cert.read('ca.pem'), [{
        private_key: cert.read('server-key.pem'), cert_chain: cert.read('server.pem'),
      }], true),
      guardians: { parents, isGuardian, children: async () => [] },
      profiles: {
        displayNames,
        isTeacher: async () => true,
        findAccountByEmail: async (email: string) =>
          email.toLowerCase() === 'known@example.test' ? parentId : undefined,
      },
      sessions: { active: async () => true },
    };
    const eligibility = new EligibilityService({ findBirthDate: async () => '2000-01-01', findRegion: async () => 'IN' });
    await expect(startEligibility(eligibility, { ...options, guardianClientFingerprints: ['invalid'] }))
      .rejects.toThrow('Invalid guardian workload fingerprint');
    const listener = await startEligibility(eligibility, options);
    server = listener.server;
    const definitions = loadSync('docs v2/internal.proto');
    function client(name: 'groups' | 'notifications' | 'other') {
      const value = new grpc.Client('localhost:' + listener.port, grpc.credentials.createSsl(
        cert.read('ca.pem'), cert.read(name + '-key.pem'), cert.read(name + '.pem'),
      ));
      clients.push(value);
      return value;
    }
    function rpc<T>(connection: grpc.Client, service: string, method: string, request: object): Promise<T> {
      const definition = definitions['circleup.internal.v1.' + service] as grpc.ServiceDefinition;
      const operation = definition[method] as grpc.MethodDefinition<object, T>;
      return new Promise((resolve, reject) => connection.makeUnaryRequest(
        operation.path, operation.requestSerialize, operation.responseDeserialize, request,
        { deadline: Date.now() + 2000 },
        (error, value) => error ? reject(error) : resolve(value!),
      ));
    }
    const expenses = client('notifications');
    const groups = client('groups');
    const outsider = client('other');
    for (const allowed of [expenses, groups]) {
      await expect(rpc(allowed, 'GuardianshipService', 'ListParents', { childId })).resolves.toEqual({
        parents: [{ id: parentId, displayName: 'Synthetic parent' }],
      });
    }
    const before = parents.mock.calls.length;
    await expect(rpc(outsider, 'GuardianshipService', 'ListParents', { childId }))
      .rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
    await expect(rpc(outsider, 'ProfileService', 'FindAccountByEmail', { email: 'known@example.test' }))
      .rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
    await expect(rpc(expenses, 'GuardianshipService', 'ListParents', { childId: 'bad' }))
      .rejects.toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
    await expect(rpc(expenses, 'GuardianshipService', 'ListParents', { childId: childId + '\n' }))
      .rejects.toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
    expect(parents).toHaveBeenCalledTimes(before);
    await expect(rpc(expenses, 'GuardianshipService', 'ListChildren', { guardianId: parentId }))
      .rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
    await expect(rpc(expenses, 'ProfileService', 'CheckTeacher', { userId: childId }))
      .rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
    await expect(rpc(expenses, 'ProfileService', 'ListDisplayNames', { userIds: [childId] }))
      .rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
    await expect(rpc(expenses, 'SessionStatusService', 'CheckSession', { userId: childId, sessionId: randomUUID() }))
      .rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
    await expect(rpc(expenses, 'EligibilityService', 'CheckJoinEligibility', { userId: childId }))
      .rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
    expect(displayNames).not.toHaveBeenCalled();

    const clientDirectory = join(directory, 'expenses');
    mkdirSync(clientDirectory);
    writeFileSync(join(clientDirectory, 'ca.pem'), cert.read('ca.pem'));
    writeFileSync(join(clientDirectory, 'cert.pem'), cert.read('notifications.pem'));
    writeFileSync(join(clientDirectory, 'key.pem'), cert.read('notifications-key.pem'));
    vi.stubEnv('EXPENSES_IDENTITY_TARGET', 'localhost:' + listener.port);
    vi.stubEnv('EXPENSES_IDENTITY_TLS_DIR', clientDirectory);
    adapter = createGuardianClient();
    await adapter.ready();
    await expect(adapter.parents(childId)).resolves.toEqual([{ id: parentId, displayName: 'Synthetic parent' }]);
    await expect(adapter.active(parentId, childId)).resolves.toBe(true);
    await expect(adapter.active(randomUUID(), childId)).resolves.toBe(false);
    const activityTlsDirectory = join(directory, 'activity-identity');
    mkdirSync(activityTlsDirectory);
    writeFileSync(join(activityTlsDirectory, 'ca.pem'), cert.read('ca.pem'));
    writeFileSync(join(activityTlsDirectory, 'cert.pem'), cert.read('notifications.pem'));
    writeFileSync(join(activityTlsDirectory, 'key.pem'), cert.read('notifications-key.pem'));
    activityIdentity = new IdentityActivityGrpc({
      address: 'localhost:' + listener.port,
      caPath: join(activityTlsDirectory, 'ca.pem'),
      certPath: join(activityTlsDirectory, 'cert.pem'),
      keyPath: join(activityTlsDirectory, 'key.pem'),
    });
    await activityIdentity.ready();
    await expect(activityIdentity.parents(childId)).resolves.toEqual([parentId]);
    // Notifications uses the same mTLS permission for fresh parent-lock decisions.
    await expect(activityIdentity.checkGuardian(parentId, childId)).resolves.toBe(true);
    await expect(activityIdentity.checkGuardian(randomUUID(), childId)).resolves.toBe(false);
    await expect(activityIdentity.checkGuardian('bad', childId)).rejects.toThrow();
    await expect(rpc(outsider, 'GuardianshipService', 'CheckGuardian', { guardianId: parentId, childId }))
      .rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
    isGuardian.mockRejectedValueOnce(Error('Identity temporarily unavailable'));
    await expect(activityIdentity.checkGuardian(parentId, childId)).rejects.toThrow();
    await expect(activityIdentity.accountForEmail('known@example.test')).resolves.toBe(parentId);
    await expect(activityIdentity.accountForEmail('unknown@example.test')).resolves.toBeUndefined();
    parents.mockRejectedValueOnce(Error('fixture unavailable'));
    await expect(adapter.parents(childId)).rejects.toMatchObject({ status: 503 });
  } finally {
    activityIdentity?.close();
    adapter?.close();
    clients.forEach(connection => connection.close());
    server?.forceShutdown();
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  }
}, 20000);
