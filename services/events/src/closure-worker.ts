import pg from 'pg';
import { runWorker } from '../../../packages/events/worker.js';
import { closeDuePolls } from './poll-closing.js';

/** Poll closure owns only the Events database. Publication is handled separately. */
async function main() {
  const connectionString = process.env.EVENTS_DATABASE_URL;
  if (!connectionString) throw Error('configuration_missing');
  const pool = new pg.Pool({
    connectionString, max: 5, connectionTimeoutMillis: 2000, statement_timeout: 5000,
  });
  pool.on('error', () => console.error('Poll closure database unavailable'));
  await runWorker(
    async () => { await pool.query('SELECT 1 FROM group_polls, poll_closure_deployment LIMIT 0'); },
    () => closeDuePolls(pool),
    async () => { await pool.end(); },
  );
}

void main().catch(() => {
  console.error('Poll closure worker startup failed');
  process.exitCode = 1;
});
