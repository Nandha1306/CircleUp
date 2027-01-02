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
import {
  arrivalEventIsCurrent,
  type LocationArrivalEvent,
} from '../services/location/src/arrival-alert.js';
import { startArrivalRpc } from '../services/location/src/arrival-rpc.js';

type ArrivalCheckRequest = {
  eventId: string;
  groupId: string;
  shareId: string;
  alertId: string;
  arrivingUserId: string;
};
type ArrivalCheckResponse = { current: boolean };
const arrivalCheckMethod = (
  loadSync('docs v2/internal.proto')['circleup.internal.v1.LocationArrivalService'] as
    grpc.ServiceDefinition
).CheckArrivalEventCurrent as grpc.MethodDefinition<
  ArrivalCheckRequest,
  ArrivalCheckResponse
>;

function checkArrival(client: grpc.Client, request: ArrivalCheckRequest) {
  return new Promise<ArrivalCheckResponse>((resolve, reject) => {
    client.makeUnaryRequest(
      arrivalCheckMethod.path,
      arrivalCheckMethod.requestSerialize,
      arrivalCheckMethod.responseDeserialize,
      request,
      { deadline: Date.now() + 1500 },
      (error, value) => (error ? reject(error) : resolve(value!)),
    );
  });
}

const arrivalRequest = (event: LocationArrivalEvent): ArrivalCheckRequest => ({
  eventId: event.id,
  groupId: event.data.groupId,
  shareId: event.data.shareId,
  alertId: event.data.alertId,
  arrivingUserId: event.data.arrivedUserId,
});

// Use the actual Groups RPC with synthetic accounts inside a disposable schema.
it.skipIf(!process.env.GROUPS_TEST_URL)(
  'enforces location consent, ordering, revocation and policy on PostgreSQL',
  async () => {
    const schema = 'loc_' + randomUUID().replaceAll('-', '');
    const url = new URL(process.env.GROUPS_TEST_URL!);
    url.searchParams.set('options', '-c search_path=' + schema);
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('DATABASE_URL', url.href);
    vi.stubEnv('LOCATION_DATABASE_URL', url.href);
    const certificateDirectory = mkdtempSync(join(tmpdir(), 'circleup-location-groups-'));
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
    vi.stubEnv('LOCATION_ARRIVAL_TLS_DIR', groupsTls);
    vi.stubEnv(
      'LOCATION_ARRIVAL_CHECK_CURRENT_CLIENT_FINGERPRINTS',
      certificates.notificationsFingerprint,
    );
    const db = getPool();
    const { server, port } = await startMembership(0);
    vi.stubEnv('LOCATION_GROUPS_PORT', String(port));
    const arrivalRpc = await startArrivalRpc(
      event => arrivalEventIsCurrent(db, event),
      0,
    );
    const arrivalClient = new grpc.Client(
      '127.0.0.1:' + arrivalRpc.port,
      grpc.credentials.createSsl(
        certificates.read('ca.pem'),
        certificates.read('notifications-key.pem'),
        certificates.read('notifications.pem'),
      ),
      { 'grpc.ssl_target_name_override': 'localhost' },
    );
    const app = createService('location', register);
    const gid = randomUUID();
    const base = '/v1/groups/' + gid + '/location';

    const call = (
      method: 'GET' | 'POST' | 'DELETE' | 'PUT',
      path: string,
      payload?: object,
      user = '1',
      key: string = randomUUID(),
    ) =>
      app.inject({
        method,
        url: path.startsWith('/v1/') ? path : base + path,
        payload,
        headers: {
          authorization: 'Bearer local-' + user,
          'idempotency-key': key,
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
      ])
        await db.query(readFileSync('services/' + path + '.sql', 'utf8'));
      await db.query("INSERT INTO groups(id,name,region) VALUES($1,'Test','IN')", [gid]);
      for (const n of ['1', '2', '3'])
        await db.query('INSERT INTO memberships(group_id,user_id,role) VALUES($1,$2,$3)', [
          gid,
          'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replaceAll('x', n),
          n === '1' ? 'owner' : 'member',
        ]);
      expect((await app.inject('/readyz')).statusCode).toBe(200);
      expect((await call('GET', '', undefined, '4')).statusCode).toBe(403);

      expect((await call('GET', '/availability')).json()).toEqual({ enabled: true });
      await db.query("UPDATE location_policy SET settings=jsonb_set(settings,'{enabled}','false') WHERE scope='global'");
      expect((await call('GET', '/availability')).json()).toEqual({ enabled: false });
      expect((await call('GET', '/availability', undefined, '4')).statusCode).toBe(403);
      await db.query("UPDATE location_policy SET settings=jsonb_set(settings,'{enabled}','true') WHERE scope='global'");

      const start = (
        seconds = 90,
        key: string = randomUUID(),
        arrivalAlert?: { pinId: string; consent: true },
        user = '1',
      ) =>
        call(
          'POST',
          '/shares',
          { durationSeconds: seconds, ...(arrivalAlert ? { arrivalAlert } : {}) },
          user,
          key,
        );

      expect((await start(901)).statusCode).toBe(400);
      const key = randomUUID();
      const first = await start(90, key);
      expect(first.statusCode, first.body).toBe(201);
      const path = '/shares/' + first.json().id;
      expect((await start(90, key)).json()).toEqual(first.json());
      expect((await start(100, key)).statusCode).toBe(409);
      const position = { latitude: 0, longitude: 0 };

      const write = (p: string, sequence: number) =>
        call('PUT', p + '/point', {
          ...position,
          sequence,
          capturedAt: new Date().toISOString(),
        });

      const snapshot = async () => (await call('GET', '', undefined, '2')).json();
      expect((await write(path, 2)).statusCode).toBe(204);
      await write(path, 1);
      expect((await snapshot()).shares[0].latestPoint.sequence).toBe(2);
      await db.query("UPDATE location_points SET expires=now()-interval '1 second'");
      await write(path, 2);
      expect((await snapshot()).shares[0].latestPoint).toBeUndefined();
      expect((await call('DELETE', path, undefined, '2')).statusCode).toBe(404);
      const [update, stop] = await Promise.all([write(path, 3), call('DELETE', path)]);
      expect([204, 409]).toContain(update.statusCode);
      expect(stop.statusCode).toBe(204);
      expect((await write(path, 4)).statusCode).toBe(409);
      expect((await snapshot()).shares).toEqual([]);
      expect((await db.query('SELECT * FROM location_points')).rowCount).toBe(0);
      const expired = '/shares/' + (await start()).json().id;
      await db.query("UPDATE location_shares SET ends=now()-interval '1 second'");
      expect((await write(expired, 1)).statusCode).toBe(409);
      const active = '/shares/' + (await start()).json().id;
      expect((await call('POST', '/pins', position)).statusCode).toBe(201);
      expect((await snapshot()).pins).toHaveLength(1);
      const admin = '/v1/admin/policies/location';

      const edit = {
        scope: { type: 'global' },
        expectedVersion: 'v1',
        values: {
          enabled: false,
          maxShareSeconds: 900,
          pinLifetimeSeconds: 300,
        },
        reason: 'Test disable',
      };

      expect((await call('PUT', admin, edit)).statusCode).toBe(403);

      const regional = await call(
        'PUT',
        admin,
        { ...edit, scope: { type: 'region', id: 'US' }, expectedVersion: 'v1' },
        'admin',
      );

      expect(regional.statusCode, regional.body).toBe(200);
      expect(regional.json().scope.id).toBe('US');
      expect((await snapshot()).pins).toHaveLength(1);
      const disabled = await call('PUT', admin, edit, 'admin');
      expect(disabled.statusCode, disabled.body).toBe(200);
      expect((await call('PUT', admin, edit, 'admin')).statusCode).toBe(409);
      expect((await start()).statusCode).toBe(403);

      expect(
        (
          await call(
            'PUT',
            admin,
            {
              ...edit,
              expectedVersion: disabled.json().version,
              values: { ...edit.values, enabled: true },
            },
            'admin',
          )
        ).statusCode,
      ).toBe(200);

      expect((await write(active, 1)).statusCode).toBe(409);
      expect((await snapshot()).pins).toEqual([]);
      // Groups returns UUIDs in lowercase. An uppercase admin edit must stop
      // existing shares and prevent a new one even when global sharing is on.
      const org = 'abcdef12-3456-4789-abcd-123456789abc';
      await db.query('UPDATE groups SET organization_id=$1 WHERE id=$2', [org, gid]);
      const live = await start();
      expect(live.statusCode).toBe(201);

      const orgEdit = {
        ...edit,
        scope: { type: 'organization', id: org.toUpperCase() },
        expectedVersion: (
          await call('GET', admin + '?scopeType=organization&scopeId=' + org, undefined, 'admin')
        ).json().version,
      };

      const saved = await call('PUT', admin, orgEdit, 'admin');
      expect(saved.statusCode, saved.body).toBe(200);

      for (const id of [org, org.toUpperCase()]) {
        const read = await call(
          'GET',
          admin + '?scopeType=organization&scopeId=' + id,
          undefined,
          'admin',
        );

        expect(read.statusCode, read.body).toBe(200);

        expect(read.json()).toEqual({
          scope: { type: 'organization', id: org },
          version: saved.json().version,
          values: edit.values,
        });
      }

      expect((await start()).statusCode).toBe(403);

      const lowerEdit = {
        ...orgEdit,
        scope: { type: 'organization', id: org },
      };

      expect((await call('PUT', admin, lowerEdit, 'admin')).statusCode).toBe(409);

      const enabled = await call(
        'PUT',
        admin,
        {
          ...lowerEdit,
          expectedVersion: saved.json().version,
          values: { ...edit.values, enabled: true },
        },
        'admin',
      );

      expect(enabled.statusCode).toBe(200);
      expect((await write('/shares/' + live.json().id, 1)).statusCode).toBe(409);
      const revoked = '/shares/' + (await start()).json().id;
      expect((await call('DELETE', revoked)).statusCode).toBe(204);

      const alertPin = await call('POST', '/pins', {
        latitude: 0,
        longitude: 0,
        label: 'Synthetic arrival gate',
      });
      expect(alertPin.statusCode).toBe(201);
      const foreignPinId = randomUUID();
      const expiredPinId = randomUUID();

      await db.query(
        `INSERT INTO location_pins(id,gid,uid,position,expires)
         VALUES($1,$2,$3,$4,clock_timestamp()+interval '1 hour'),
               ($5,$6,$3,$4,clock_timestamp()-interval '1 second')`,
        [
          foreignPinId,
          randomUUID(),
          '11111111-1111-4111-8111-111111111111',
          { latitude: 0, longitude: 0 },
          expiredPinId,
          gid,
        ],
      );

      expect(
        (
          await call('POST', '/shares', {
            durationSeconds: 90,
            arrivalAlert: { pinId: alertPin.json().id, consent: false },
          })
        ).statusCode,
      ).toBe(400);
      for (const pinId of [foreignPinId, expiredPinId]) {
        expect(
          (
            await call('POST', '/shares', {
              durationSeconds: 90,
              arrivalAlert: { pinId, consent: true },
            })
          ).statusCode,
        ).toBe(404);
      }

      const consented = await start(90, randomUUID(), {
        pinId: alertPin.json().id,
        consent: true,
      });
      expect(consented.statusCode, consented.body).toBe(201);
      const consentedPath = '/shares/' + consented.json().id;
      const savedDestination = await db.query(
        'SELECT destination,destination_label FROM location_arrival_alerts WHERE share_id=$1',
        [consented.json().id],
      );
      expect(savedDestination.rows[0]).toEqual({
        destination: { latitude: 0, longitude: 0 },
        destination_label: 'Synthetic arrival gate',
      });
      await db.query('UPDATE location_pins SET position=$2 WHERE id=$1', [
        alertPin.json().id,
        { latitude: 0, longitude: 0.1, label: 'Changed after share start' },
      ]);

      const ownerShare = (await call('GET', '', undefined, '1'))
        .json()
        .shares.find((share: { id: string }) => share.id === consented.json().id);
      expect(ownerShare.arrivalAlert).toEqual({
        pinId: alertPin.json().id,
        label: 'Synthetic arrival gate',
      });
      const memberShare = (await snapshot()).shares.find(
        (share: { id: string }) => share.id === consented.json().id,
      );
      expect(memberShare.arrivalAlert).toBeUndefined();

      const putAlertPoint = (
        latitude: number,
        longitude: number,
        sequence: number,
        capturedAt = new Date().toISOString(),
        accuracyMeters?: number,
      ) =>
        call('PUT', consentedPath + '/point', {
          latitude,
          longitude,
          sequence,
          capturedAt,
          ...(accuracyMeters === undefined ? {} : { accuracyMeters }),
        });

      expect(
        (await putAlertPoint(0, 0, 20, new Date(Date.now() - 60_001).toISOString(), 0)).statusCode,
      ).toBe(204);
      expect(
        (await putAlertPoint(0, 0, 21, new Date(Date.now() + 1_000).toISOString(), 0)).statusCode,
      ).toBe(204);
      expect((await putAlertPoint(0, 0, 22)).statusCode).toBe(204);
      expect((await putAlertPoint(0, 0, 23, new Date().toISOString(), 50.01)).statusCode).toBe(204);
      expect((await putAlertPoint(0, 0.1, 24, new Date().toISOString(), 0)).statusCode).toBe(204);
      expect(
        (
          await db.query(
            "SELECT id FROM location_event_outbox WHERE payload->>'type'='location.arrival'",
          )
        ).rowCount,
      ).toBe(0);

      const concurrentArrivals = await Promise.all([
        putAlertPoint(0, 0, 25, new Date().toISOString(), 50),
        putAlertPoint(0, 0, 26, new Date().toISOString(), 50),
      ]);
      expect(concurrentArrivals.map(response => response.statusCode)).toEqual([204, 204]);
      const eventRows = await db.query<{ payload: LocationArrivalEvent }>(
        "SELECT payload FROM location_event_outbox WHERE payload->>'type'='location.arrival'",
      );
      expect(eventRows.rowCount).toBe(1);
      const arrivalEvent = eventRows.rows[0].payload;
      expect(JSON.stringify(arrivalEvent)).not.toMatch(/latitude|longitude|accuracyMeters/);
      expect(await arrivalEventIsCurrent(db, arrivalEvent)).toBe(true);
      const statusRequest = arrivalRequest(arrivalEvent);
      await expect(checkArrival(arrivalClient, statusRequest)).resolves.toEqual({
        current: true,
      });
      expect(
        await arrivalEventIsCurrent(db, {
          ...arrivalEvent,
          id: randomUUID(),
        }),
      ).toBe(false);
      for (const field of ['groupId', 'shareId', 'alertId', 'arrivedUserId'] as const) {
        expect(
          await arrivalEventIsCurrent(db, {
            ...arrivalEvent,
            data: { ...arrivalEvent.data, [field]: randomUUID() },
          }),
        ).toBe(false);
      }
      for (const field of [
        'eventId',
        'groupId',
        'shareId',
        'alertId',
        'arrivingUserId',
      ] as const) {
        await expect(
          checkArrival(arrivalClient, {
            ...statusRequest,
            [field]: randomUUID(),
          }),
        ).resolves.toEqual({ current: false });
      }

      expect((await putAlertPoint(0, 0.1, 27, new Date().toISOString(), 50)).statusCode).toBe(204);
      expect((await putAlertPoint(0, 0, 28, new Date().toISOString(), 50)).statusCode).toBe(204);
      expect(
        (
          await db.query(
            "SELECT id FROM location_event_outbox WHERE payload->>'type'='location.arrival' AND payload->'data'->>'shareId'=$1",
            [consented.json().id],
          )
        ).rowCount,
      ).toBe(1);

      expect(
        (await call('DELETE', consentedPath + '/arrival-alert', undefined, '2')).statusCode,
      ).toBe(404);
      expect(await arrivalEventIsCurrent(db, arrivalEvent)).toBe(true);
      const currentOwnerShare = (await call('GET', '', undefined, '1'))
        .json()
        .shares.find((share: { id: string }) => share.id === consented.json().id);
      expect(currentOwnerShare.arrivalAlert).toEqual({
        pinId: alertPin.json().id,
        label: 'Synthetic arrival gate',
      });

      expect((await call('DELETE', consentedPath + '/arrival-alert')).statusCode).toBe(204);
      const revokedOwnerShare = (await call('GET', '', undefined, '1'))
        .json()
        .shares.find((share: { id: string }) => share.id === consented.json().id);
      expect(revokedOwnerShare.arrivalAlert).toBeUndefined();
      expect(
        (await db.query('SELECT stopped FROM location_shares WHERE id=$1', [consented.json().id]))
          .rows[0].stopped,
      ).toBe(false);
      expect(await arrivalEventIsCurrent(db, arrivalEvent)).toBe(false);
      await expect(checkArrival(arrivalClient, statusRequest)).resolves.toEqual({
        current: false,
      });
      expect((await call('DELETE', consentedPath)).statusCode).toBe(204);

      const secondPin = await call(
        'POST',
        '/pins',
        { latitude: 1, longitude: 1, label: 'Synthetic stop gate' },
        '2',
      );
      const secondShare = await start(
        90,
        randomUUID(),
        { pinId: secondPin.json().id, consent: true },
        '2',
      );
      const secondPath = '/shares/' + secondShare.json().id;
      expect(
        (
          await call(
            'PUT',
            secondPath + '/point',
            {
              latitude: 1,
              longitude: 1,
              sequence: 1,
              capturedAt: new Date().toISOString(),
              accuracyMeters: 0,
            },
            '2',
          )
        ).statusCode,
      ).toBe(204);
      const secondEvent = (
        await db.query<{ payload: LocationArrivalEvent }>(
          "SELECT payload FROM location_event_outbox WHERE payload->>'type'='location.arrival' AND payload->'data'->>'shareId'=$1",
          [secondShare.json().id],
        )
      ).rows[0].payload;
      expect(await arrivalEventIsCurrent(db, secondEvent)).toBe(true);
      expect((await call('DELETE', secondPath, undefined, '2')).statusCode).toBe(204);
      expect(await arrivalEventIsCurrent(db, secondEvent)).toBe(false);

      const expiryPin = await call(
        'POST',
        '/pins',
        { latitude: 2, longitude: 2, label: 'Synthetic expiry gate' },
        '3',
      );
      const expiryShare = await start(
        90,
        randomUUID(),
        { pinId: expiryPin.json().id, consent: true },
        '3',
      );
      expect(
        (
          await call(
            'PUT',
            '/shares/' + expiryShare.json().id + '/point',
            {
              latitude: 2,
              longitude: 2,
              sequence: 1,
              capturedAt: new Date().toISOString(),
              accuracyMeters: 0,
            },
            '3',
          )
        ).statusCode,
      ).toBe(204);
      const expiryEvent = (
        await db.query<{ payload: LocationArrivalEvent }>(
          "SELECT payload FROM location_event_outbox WHERE payload->>'type'='location.arrival' AND payload->'data'->>'shareId'=$1",
          [expiryShare.json().id],
        )
      ).rows[0].payload;
      await db.query("UPDATE location_shares SET ends=clock_timestamp()-interval '1 second' WHERE id=$1", [
        expiryShare.json().id,
      ]);
      expect(await arrivalEventIsCurrent(db, expiryEvent)).toBe(false);

      const policyPin = await call(
        'POST',
        '/pins',
        { latitude: 3, longitude: 3, label: 'Synthetic policy gate' },
        '3',
      );
      const policyShare = await start(
        90,
        randomUUID(),
        { pinId: policyPin.json().id, consent: true },
        '3',
      );
      expect(
        (
          await call(
            'PUT',
            '/shares/' + policyShare.json().id + '/point',
            {
              latitude: 3,
              longitude: 3,
              sequence: 1,
              capturedAt: new Date().toISOString(),
              accuracyMeters: 0,
            },
            '3',
          )
        ).statusCode,
      ).toBe(204);
      const policyEvent = (
        await db.query<{ payload: LocationArrivalEvent }>(
          "SELECT payload FROM location_event_outbox WHERE payload->>'type'='location.arrival' AND payload->'data'->>'shareId'=$1",
          [policyShare.json().id],
        )
      ).rows[0].payload;
      const currentPolicy = await call(
        'GET',
        admin + '?scopeType=organization&scopeId=' + org,
        undefined,
        'admin',
      );
      const disabledOrganization = await call(
        'PUT',
        admin,
        {
          ...edit,
          scope: { type: 'organization', id: org },
          expectedVersion: currentPolicy.json().version,
          values: { ...edit.values, enabled: false },
        },
        'admin',
      );
      expect(disabledOrganization.statusCode, disabledOrganization.body).toBe(200);
      expect(await arrivalEventIsCurrent(db, policyEvent)).toBe(false);

      await db.query("UPDATE memberships SET status='removed' WHERE role='owner'");
      expect((await write(revoked, 1)).statusCode).toBe(403);
      expect((await db.query('SELECT * FROM location_shares WHERE NOT stopped')).rowCount).toBe(0);

      // More than two owner-check batches must still hide and revoke a removed member.
      const batchCircle = randomUUID();
      const owners = Array.from({ length: 17 }, () => randomUUID());
      const viewer = '22222222-2222-4222-8222-222222222222';
      await db.query("INSERT INTO groups(id,name,region) VALUES($1,'Synthetic batch circle','IN')", [batchCircle]);
      await db.query(`INSERT INTO memberships(group_id,user_id,role,status)
        SELECT $1,id,CASE WHEN id=$3 THEN 'owner' ELSE 'member' END,
          CASE WHEN id=$4 THEN 'removed' ELSE 'active' END
        FROM unnest($2::uuid[]) id`, [batchCircle, [...owners, viewer], owners[0], owners[16]]);
      await db.query(`INSERT INTO location_shares(gid,uid,region,ends)
        SELECT $1,id,'IN',clock_timestamp()+interval '2 minutes' FROM unnest($2::uuid[]) id`,
      [batchCircle, owners]);
      await db.query(`INSERT INTO location_pins(gid,uid,position,expires)
        SELECT $1,id,'{"latitude":0,"longitude":0}'::jsonb,clock_timestamp()+interval '2 minutes'
        FROM unnest($2::uuid[]) id`, [batchCircle, owners]);
      const batched = await call('GET', '/v1/groups/' + batchCircle + '/location', undefined, '2');
      expect(batched.statusCode, batched.body).toBe(200);
      for (const kind of ['shares', 'pins']) {
        expect(batched.json()[kind].map((row: { userId: string }) => row.userId).sort())
          .toEqual(owners.slice(0, 16).sort());
      }
      expect((await db.query('SELECT stopped FROM location_shares WHERE gid=$1 AND uid=$2',
        [batchCircle, owners[16]])).rows[0].stopped).toBe(true);
      expect((await db.query('SELECT 1 FROM location_pins WHERE gid=$1 AND uid=$2',
        [batchCircle, owners[16]])).rowCount).toBe(0);
    } finally {
      await app.close();
      arrivalClient.close();
      arrivalRpc.server.forceShutdown();
      server.forceShutdown();
      await db.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await db.end();
      rmSync(certificateDirectory, { recursive: true, force: true });
      vi.unstubAllEnvs();
    }
  },
  20000,
);
