import { runWorker } from '../../../packages/events/worker.js';
import { pushIdentity, sendBrowserPushes } from './browser-push.js';
import { checkDatabaseReady, closePool } from './db.js';

/** Send browser notices as their own process, without starting HTTP. */
async function main(): Promise<void> {
  const identity = pushIdentity();
  if (!identity || !process.env.DATABASE_URL) throw Error('Worker configuration missing');

  await runWorker(checkDatabaseReady, () => sendBrowserPushes(identity), closePool);
}

void main().catch(() => {
  console.error('Browser push worker startup failed');
  process.exitCode = 1;
});
