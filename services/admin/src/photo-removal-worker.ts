import pg from 'pg';
import { runWorker } from '../../../packages/events/worker.js';
import { PhotoRemovalConsumer } from './photos.js';

/** Standalone consumer for photos removed by an admin; does not start HTTP. */
async function main() {
  const connectionString = process.env.ADMIN_DATABASE_URL;
  // Media has its own queue setting; without it, all streams share the events queue.
  const valkeyUrl = process.env.MEDIA_VALKEY_URL || process.env.EVENTS_VALKEY_URL;

  if (!connectionString || !valkeyUrl) throw new Error('configuration_missing');

  const pool = new pg.Pool({ connectionString, max: 2, connectionTimeoutMillis: 5000 });
  pool.on('error', () => console.error('Admin database unavailable'));
  const consumer = new PhotoRemovalConsumer(valkeyUrl, pool);

  await runWorker(
    async () => {
      await pool.query('SELECT p.id FROM photo_actions p, reports r, report_decisions d LIMIT 0');
    },
    () => consumer.tick(),
    async () => {
      consumer.close();
      await pool.end();
    },
  );
}

void main().catch(() => {
  console.error('Photo removal worker startup failed');
  process.exitCode = 1;
});
