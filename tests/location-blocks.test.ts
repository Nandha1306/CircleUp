import { it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { getPool } from '../services/groups/src/db.js';
import { startMembership } from '../services/groups/src/membership.js';
import { createService } from '../packages/server/index.js';
import { register } from '../services/location/src/routes.js';
import { localCertificates } from '../scripts/local/certificates.js';

const userId = (n: string) => 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replaceAll('x', n);

it.skipIf(!process.env.GROUPS_TEST_URL)(
  'hides location between blocked members without stopping shares and keeps school class rules',
  async () => {
    const schema = 'loc_blk_' + randomUUID().replaceAll('-', '');
    const url = new URL(process.env.GROUPS_TEST_URL!);
    url.searchParams.set('options', '-c search_path=' + schema);
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('DATABASE_URL', url.href);
    vi.stubEnv('LOCATION_DATABASE_URL', url.href);

    const certificateDirectory = mkdtempSync(join(tmpdir(), 'circleup-location-blocks-'));
    const certificates = localCertificates(certificateDirectory);
    const groupsTls = join(certificateDirectory, 'groups-server');
    const locationTls = join(certificateDirectory, 'location-client');

    for (const directory of [groupsTls, locationTls]) mkdirSync(directory);

    for (const [target, source] of [
      ['key.pem', 'server-key.pem'],
      ['cert.pem', 'server.pem'],
      ['ca.pem', 'ca.pem'],
    ]) {
      writeFileSync(join(groupsTls, target), certificates.read(source));
    }

    for (const [target, source] of [
      ['key.pem', 'location-key.pem'],
      ['cert.pem', 'location.pem'],
      ['ca.pem', 'ca.pem'],
    ]) {
      writeFileSync(join(locationTls, target), certificates.read(source));
    }

    vi.stubEnv('GROUPS_MEMBERSHIP_TLS_DIR', groupsTls);
    vi.stubEnv(
      'GROUPS_MEMBERSHIP_CHECK_CLIENT_FINGERPRINTS',
      certificates.locationFingerprint,
    );
    vi.stubEnv('LOCATION_GROUPS_TLS_DIR', locationTls);
    vi.stubEnv('MEMBER_IDENTITY_TLS_DIR', locationTls);

    const db = getPool();
    const { server, port } = await startMembership(0);
    vi.stubEnv('LOCATION_GROUPS_PORT', String(port));

    const teacherId = userId('1');
    const studentId = userId('2');
    const observerId = userId('3');

    const profileService = loadSync('docs v2/internal.proto')[
      'circleup.internal.v1.ProfileService'
    ] as grpc.ServiceDefinition;
    const identityServer = new grpc.Server();

    identityServer.addService(profileService, {
      CheckAccountStatus: (
        call: grpc.ServerUnaryCall<{ userId: string }, unknown>,
        done: grpc.sendUnaryData<unknown>,
      ) => {
        done(null, {
          active: true,
          adult: call.request.userId === teacherId,
          teacher: call.request.userId === teacherId,
        });
      },
    });

    const identityPort = await new Promise<number>((resolve, reject) =>
      identityServer.bindAsync(
        '127.0.0.1:0',
        grpc.ServerCredentials.createSsl(
          certificates.read('ca.pem'),
          [
            {
              private_key: certificates.read('server-key.pem'),
              cert_chain: certificates.read('server.pem'),
            },
          ],
          true,
        ),
        (err, bound) => (err ? reject(err) : resolve(bound)),
      ),
    );

    vi.stubEnv('MEMBER_IDENTITY_TARGET', 'localhost:' + identityPort);

    const app = createService('location', register);
    const gid = randomUUID();
    const schoolGid = randomUUID();

    const call = (
      method: 'GET' | 'POST' | 'DELETE',
      groupId: string,
      path: string,
      payload?: object,
      user = '1',
    ) =>
      app.inject({
        method,
        url: '/v1/groups/' + groupId + '/location' + path,
        payload,
        headers: {
          authorization: 'Bearer local-' + user,
          'idempotency-key': randomUUID(),
        },
      });

    try {
      await db.query('CREATE SCHEMA ' + schema);

      for (const path of [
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
        'location/migrations/005_arrival_alerts',
      ]) {
        await db.query(readFileSync('services/' + path + '.sql', 'utf8'));
      }

      await db.query("INSERT INTO groups(id,name,region) VALUES($1,'Circle','IN')", [gid]);

      for (const n of ['1', '2', '3']) {
        await db.query('INSERT INTO memberships(group_id,user_id,role) VALUES($1,$2,$3)', [
          gid,
          userId(n),
          n === '1' ? 'owner' : 'member',
        ]);
      }

      const shareA = await call('POST', gid, '/shares', { durationSeconds: 90 }, '1');
      const shareB = await call('POST', gid, '/shares', { durationSeconds: 90 }, '2');
      const pinA = await call('POST', gid, '/pins', { latitude: 1, longitude: 1 }, '1');
      const pinB = await call('POST', gid, '/pins', { latitude: 2, longitude: 2 }, '2');
      expect(shareA.statusCode).toBe(201);
      expect(shareB.statusCode).toBe(201);
      expect(pinA.statusCode).toBe(201);
      expect(pinB.statusCode).toBe(201);

      await db.query('INSERT INTO member_blocks(blocker_id,blocked_id) VALUES($1,$2)', [
        teacherId,
        studentId,
      ]);

      const viewA = (await call('GET', gid, '', undefined, '1')).json();
      const viewB = (await call('GET', gid, '', undefined, '2')).json();
      const viewC = (await call('GET', gid, '', undefined, '3')).json();

      expect(viewA.shares.map((row: { userId: string }) => row.userId)).toEqual([teacherId]);
      expect(viewA.pins.map((row: { userId: string }) => row.userId)).toEqual([teacherId]);
      expect(viewB.shares.map((row: { userId: string }) => row.userId)).toEqual([studentId]);
      expect(viewB.pins.map((row: { userId: string }) => row.userId)).toEqual([studentId]);
      expect(viewC.shares.map((row: { userId: string }) => row.userId).sort()).toEqual(
        [teacherId, studentId].sort(),
      );
      expect(viewC.pins.map((row: { userId: string }) => row.userId).sort()).toEqual(
        [teacherId, studentId].sort(),
      );

      // Reading the map must not revoke either blocked member's running share.
      const running = await db.query(
        'SELECT uid,stopped FROM location_shares WHERE gid=$1 ORDER BY uid',
        [gid],
      );
      expect(running.rows).toEqual([
        { uid: teacherId, stopped: false },
        { uid: studentId, stopped: false },
      ]);

      // Arrival alerts on a blocked owner's pin are refused in both directions without revoking.
      expect((await call('DELETE', gid, '/shares/' + shareA.json().id, undefined, '1')).statusCode).toBe(204);
      const alertAOnB = await call(
        'POST',
        gid,
        '/shares',
        { durationSeconds: 90, arrivalAlert: { pinId: pinB.json().id, consent: true } },
        '1',
      );
      expect(alertAOnB.statusCode).toBe(404);
      expect(alertAOnB.json().title).toBe('Current group pin required');
      expect(
        (await db.query('SELECT stopped FROM location_shares WHERE id=$1', [shareB.json().id]))
          .rows[0].stopped,
      ).toBe(false);
      expect(
        (await db.query('SELECT 1 FROM location_pins WHERE id=$1', [pinB.json().id])).rowCount,
      ).toBe(1);

      expect((await call('DELETE', gid, '/shares/' + shareB.json().id, undefined, '2')).statusCode).toBe(204);
      const alertBOnA = await call(
        'POST',
        gid,
        '/shares',
        { durationSeconds: 90, arrivalAlert: { pinId: pinA.json().id, consent: true } },
        '2',
      );
      expect(alertBOnA.statusCode).toBe(404);
      expect(alertBOnA.json().title).toBe('Current group pin required');
      expect(
        (await db.query('SELECT 1 FROM location_pins WHERE id=$1', [pinA.json().id])).rowCount,
      ).toBe(1);

      // Unblocking makes both pins visible again.
      await db.query('DELETE FROM member_blocks WHERE blocker_id=$1 AND blocked_id=$2', [
        teacherId,
        studentId,
      ]);
      const unblockedA = (await call('GET', gid, '', undefined, '1')).json();
      const unblockedB = (await call('GET', gid, '', undefined, '2')).json();
      expect(unblockedA.pins.map((row: { userId: string }) => row.userId).sort()).toEqual(
        [teacherId, studentId].sort(),
      );
      expect(unblockedB.pins.map((row: { userId: string }) => row.userId).sort()).toEqual(
        [teacherId, studentId].sort(),
      );

      // School classes keep today's rule: a teacher still sees a student who blocked them.
      await db.query(
        "INSERT INTO groups(id,name,region,is_school) VALUES($1,'Class','IN',true)",
        [schoolGid],
      );
      await db.query('INSERT INTO memberships(group_id,user_id,role) VALUES($1,$2,$3)', [
        schoolGid,
        teacherId,
        'owner',
      ]);
      await db.query('INSERT INTO memberships(group_id,user_id,role) VALUES($1,$2,$3)', [
        schoolGid,
        studentId,
        'member',
      ]);
      // Third member: these migrations keep the group minimum at 3.
      await db.query('INSERT INTO memberships(group_id,user_id,role) VALUES($1,$2,$3)', [
        schoolGid,
        observerId,
        'member',
      ]);
      await db.query(
        'INSERT INTO class_location_consents(group_id,child_id,parent_id) VALUES($1,$2,$3)',
        [schoolGid, studentId, observerId],
      );
      const studentShare = await call('POST', schoolGid, '/shares', { durationSeconds: 90 }, '2');
      const studentPin = await call('POST', schoolGid, '/pins', { latitude: 3, longitude: 3 }, '2');
      expect(studentShare.statusCode).toBe(201);
      expect(studentPin.statusCode).toBe(201);

      await db.query('INSERT INTO member_blocks(blocker_id,blocked_id) VALUES($1,$2)', [
        studentId,
        teacherId,
      ]);

      const teacherView = (await call('GET', schoolGid, '', undefined, '1')).json();
      expect(teacherView.school).toBe(true);
      expect(teacherView.shares.map((row: { userId: string }) => row.userId)).toEqual([studentId]);
      expect(teacherView.pins.map((row: { userId: string }) => row.userId)).toEqual([studentId]);
    } finally {
      await app.close();
      identityServer.forceShutdown();
      server.forceShutdown();
      await db.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await db.end();
      rmSync(certificateDirectory, { recursive: true, force: true });
      vi.unstubAllEnvs();
    }
  },
  20000,
);
