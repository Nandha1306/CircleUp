import pg from 'pg';
import { start } from '../../../packages/server/index.js';
import { GrpcMembership } from '../../media/src/membership-grpc.js';
import { register, readiness } from './routes.js';

const connectionString = process.env.EVENTS_DATABASE_URL;
if (!connectionString) {
  // The transport-only Compose stack has no database or Identity credentials.
  await start('events', 8110, app => register(app));
} else {
  await startConfigured(connectionString);
}

async function startConfigured(connectionString: string) {
  const pool = new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 2000 });
  const peer = new GrpcMembership({
    address: process.env.EVENTS_GROUPS_GRPC_ADDRESS ?? 'groups:9102',
    caPath: process.env.EVENTS_GROUPS_CA_FILE ?? '/run/tls/ca.pem',
    certPath: process.env.EVENTS_GROUPS_CERT_FILE ?? '/run/tls/cert.pem',
    keyPath: process.env.EVENTS_GROUPS_KEY_FILE ?? '/run/tls/key.pem',
  });

  await start('events', 8110, app => {
    app.addHook('onClose', async () => {
      peer.close();
      await pool.end();
    });
    register(app, pool, peer);
  }, readiness(pool, peer));
}
