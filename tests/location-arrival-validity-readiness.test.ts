import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { localCertificates } from '../scripts/local/certificates.js';
import {
  arrivalEventIsCurrent,
  type LocationArrivalEvent,
} from '../services/location/src/arrival-alert.js';
import { startArrivalRpc } from '../services/location/src/arrival-rpc.js';

type Request = {
  eventId: string;
  groupId: string;
  shareId: string;
  alertId: string;
  arrivingUserId: string;
};

const method = (
  loadSync('docs v2/internal.proto')['circleup.internal.v1.LocationArrivalService'] as
    grpc.ServiceDefinition
).CheckArrivalEventCurrent as grpc.MethodDefinition<Request, { current: boolean }>;

// The runner must create a new database. Never migrate an acceptance/service database.
describe.skipIf(!process.env.ARRIVAL_READINESS_DATABASE_URL)(
  'Location durable validity readiness on a disposable PostgreSQL database',
  () => {
    let db: pg.Pool;
    let rpc: Awaited<ReturnType<typeof startArrivalRpc>>;
    let client: grpc.Client;
    let directory: string;
    let event: LocationArrivalEvent;
    let request: Request;

    const invoke = (value = request) =>
      new Promise<{ current: boolean }>((resolve, reject) => {
        client.makeUnaryRequest(
          method.path,
          method.requestSerialize,
          method.responseDeserialize,
          value,
          { deadline: Date.now() + 2000 },
          (error, response) => error ? reject(error) : resolve(response!),
        );
      });

    beforeAll(async () => {
      const url = new URL(process.env.ARRIVAL_READINESS_DATABASE_URL!);
      if (!/^\/arrival_readiness_[a-f0-9]{32}$/.test(url.pathname)) {
        throw new Error('A uniquely named arrival_readiness fixture database is required');
      }
      db = new pg.Pool({ connectionString: url.href, max: 2 });
      for (const name of readdirSync('services/location/migrations').sort()) {
        if (name.endsWith('.sql')) {
          await db.query(readFileSync(join('services/location/migrations', name), 'utf8'));
        }
      }

      directory = mkdtempSync(join(tmpdir(), 'circleup-arrival-readiness-db-'));
      const certificates = localCertificates(directory);
      writeFileSync(join(directory, 'key.pem'), certificates.read('server-key.pem'));
      writeFileSync(join(directory, 'cert.pem'), certificates.read('server.pem'));
      vi.stubEnv('CIRCLEUP_LOCAL', '1');
      vi.stubEnv('NODE_ENV', 'test');
      vi.stubEnv('LOCATION_ARRIVAL_TLS_DIR', directory);
      vi.stubEnv(
        'LOCATION_ARRIVAL_CHECK_CURRENT_CLIENT_FINGERPRINTS',
        certificates.notificationsFingerprint,
      );
      rpc = await startArrivalRpc(reference => arrivalEventIsCurrent(db, reference), 0);
      client = new grpc.Client(
        '127.0.0.1:' + rpc.port,
        grpc.credentials.createSsl(
          certificates.read('ca.pem'),
          certificates.read('notifications-key.pem'),
          certificates.read('notifications.pem'),
        ),
        { 'grpc.ssl_target_name_override': 'localhost' },
      );
    }, 30000);

    beforeEach(async () => {
      const id = randomUUID();
      event = {
        id,
        type: 'location.arrival',
        version: 1,
        source: 'location',
        occurredAt: new Date().toISOString(),
        subject: id,
        requestId: 'synthetic-readiness',
        data: {
          groupId: randomUUID(),
          shareId: randomUUID(),
          alertId: id,
          arrivedUserId: randomUUID(),
        },
      };
      request = {
        eventId: id,
        groupId: event.data.groupId,
        shareId: event.data.shareId,
        alertId: id,
        arrivingUserId: event.data.arrivedUserId,
      };
      await db.query("UPDATE location_policy SET settings=jsonb_set(settings,'{enabled}','true')");
      await db.query(
        `INSERT INTO location_shares(id,gid,uid,region,ends)
         VALUES($1,$2,$3,'synthetic',clock_timestamp()+interval '10 minutes')`,
        [request.shareId, request.groupId, request.arrivingUserId],
      );
      await db.query(
        `INSERT INTO location_arrival_alerts(
           share_id,group_id,owner_id,pin_id,destination,destination_label,reached_at,event_id
         ) VALUES($1,$2,$3,$4,'{"latitude":0.001,"longitude":0.001}',
                  'Synthetic readiness pin',clock_timestamp(),$5)`,
        [request.shareId, request.groupId, request.arrivingUserId, randomUUID(), id],
      );
      await db.query('INSERT INTO location_event_outbox(id,payload) VALUES($1,$2)', [id, event]);
    });

    afterAll(async () => {
      client?.close();
      rpc?.server.forceShutdown();
      await db?.end();
      vi.unstubAllEnvs();
      if (directory) rmSync(directory, { recursive: true, force: true });
    });

    it('matches all five approved identifiers against durable rows over mTLS', async () => {
      await expect(invoke()).resolves.toEqual({ current: true });
      for (const field of Object.keys(request) as (keyof Request)[]) {
        await expect(invoke({ ...request, [field]: randomUUID() })).resolves.toEqual({
          current: false,
        });
      }
      expect(JSON.stringify(event)).not.toMatch(/latitude|longitude|destination/);
    });

    it('withdrawn consent invalidates an already emitted event', async () => {
      await expect(invoke()).resolves.toEqual({ current: true });
      await db.query(
        'UPDATE location_arrival_alerts SET revoked_at=clock_timestamp() WHERE share_id=$1',
        [request.shareId],
      );
      await expect(invoke()).resolves.toEqual({ current: false });
    });

    it('stopping the share invalidates an already emitted event', async () => {
      await db.query('UPDATE location_shares SET stopped=true WHERE id=$1', [request.shareId]);
      await expect(invoke()).resolves.toEqual({ current: false });
    });

    it('share-session expiry invalidates the event without relying on an expiry worker', async () => {
      await db.query(
        "UPDATE location_shares SET ends=clock_timestamp()-interval '1 second' WHERE id=$1",
        [request.shareId],
      );
      await expect(invoke()).resolves.toEqual({ current: false });
    });

    it('disabled Location policy suppresses a previously valid event', async () => {
      await db.query("UPDATE location_policy SET settings=jsonb_set(settings,'{enabled}','false')");
      await expect(invoke()).resolves.toEqual({ current: false });
    });

    it('a real query failure returns UNAVAILABLE and a later retry recovers', async () => {
      await db.query('ALTER TABLE location_event_outbox RENAME TO readiness_unavailable_outbox');
      try {
        await expect(invoke()).rejects.toMatchObject({ code: grpc.status.UNAVAILABLE });
      } finally {
        await db.query('ALTER TABLE readiness_unavailable_outbox RENAME TO location_event_outbox');
      }
      await expect(invoke()).resolves.toEqual({ current: true });
    });
  },
);
