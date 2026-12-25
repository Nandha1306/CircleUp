import pg from 'pg';
import { start } from '../../../packages/server/index.js';
import { EventMembership } from './membership.js';
import { EventCalls } from './calls.js';
import { register, readiness } from './routes.js';

const connectionString = process.env.EVENTS_DATABASE_URL;

if (!connectionString) {
  // The transport-only Compose stack has no database or Identity credentials.
  await start('events', 8110, app => register(app));
} else {
  await startConfigured(connectionString);
}

/** Start Events with its required database and Groups peer, plus optional Calls. */
async function startConfigured(connectionString: string) {
  const pool = new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 2000 });

  const peer = new EventMembership(process.env.EVENTS_GROUPS_GRPC_ADDRESS ?? 'groups:9102', {
    caPath: process.env.EVENTS_GROUPS_CA_FILE ?? '/run/tls/ca.pem',
    certPath: process.env.EVENTS_GROUPS_CERT_FILE ?? '/run/tls/cert.pem',
    keyPath: process.env.EVENTS_GROUPS_KEY_FILE ?? '/run/tls/key.pem',
  });

  const callsAddress = process.env.EVENTS_CALLS_GRPC_ADDRESS;

  const calls = callsAddress
    ? (() => {
        try {
          return new EventCalls(callsAddress, {
            caPath: process.env.EVENTS_CALLS_CA_FILE ?? '/run/tls/ca.pem',
            certPath: process.env.EVENTS_CALLS_CERT_FILE ?? '/run/tls/cert.pem',
            keyPath: process.env.EVENTS_CALLS_KEY_FILE ?? '/run/tls/key.pem',
          });
        } catch {
          // A broken Calls certificate must not take event creation, listing or RSVP offline.
          return undefined;
        }
      })()
    : undefined;

  await start(
    'events',
    8110,
    app => {
      app.addHook('onClose', async () => {
        peer.close();
        calls?.close();
        await pool.end();
      });

      register(app, pool, peer, calls);
    },
    readiness(pool, peer),
  );
}
