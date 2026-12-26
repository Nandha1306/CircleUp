import { start } from '../../../packages/server/index.js';
import pg from 'pg';
import { arrivalEventIsCurrent } from './arrival-alert.js';
import { startArrivalRpc } from './arrival-rpc.js';
import { register } from './routes.js';

const connectionString = process.env.LOCATION_DATABASE_URL;
if (!connectionString) throw new Error('LOCATION_DATABASE_URL is required');

const database = new pg.Pool({
  connectionString,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

const arrivalRpc = await startArrivalRpc(
  event => arrivalEventIsCurrent(database, event),
);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () =>
    arrivalRpc.server.tryShutdown(() => void database.end()),
  );
}

await start('location', 8105, register);
