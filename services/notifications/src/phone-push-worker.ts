import { runWorker } from '../../../packages/events/worker.js';
import { phonePush, sendPhonePushes } from './phone-push.js';
import { checkDatabaseReady, closePool, getPool } from './db.js';

async function main() {
  const sender = phonePush();
  if (!sender) throw new Error('Phone push is disabled or not configured');
  await runWorker(async () => {
    await checkDatabaseReady();
    await getPool().query('SELECT phone_push_due FROM notifications LIMIT 0');
  }, () => sendPhonePushes(sender), closePool);
}

void main().catch(() => {
  console.error('Phone push worker startup failed');
  process.exitCode = 1;
});
