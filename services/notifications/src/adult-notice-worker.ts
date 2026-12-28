import { runWorker } from '../../../packages/events/worker.js';
import { AdultNoticeConsumer } from './adult-notice.js';
import { closePool, getPool } from './db.js';

/** Standalone consumer for "you are now 18" notices; does not start HTTP. */
async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  const valkeyUrl = process.env.EVENTS_VALKEY_URL;

  if (!databaseUrl || !valkeyUrl) throw Error('configuration_missing');

  const consumer = new AdultNoticeConsumer(valkeyUrl);

  await runWorker(
    async () => {
      await getPool().query('SELECT event_id FROM notifications LIMIT 0');
    },
    () => consumer.tick(),
    async () => {
      consumer.close();
      await closePool();
    },
  );
}

void main().catch(() => {
  console.error('Adult notice worker startup failed');
  process.exitCode = 1;
});
