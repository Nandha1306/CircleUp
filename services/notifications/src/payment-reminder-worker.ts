import { pathToFileURL } from 'node:url';
import { runWorker } from '../../../packages/events/worker.js';
import { checkDatabaseReady, closePool } from './db.js';
import { PaymentReminderConsumer } from './payment-reminders.js';
import { ReminderMembership } from './reminder-membership.js';

/** Run the private inbox projection with bounded retries and graceful shutdown. */
async function main(): Promise<void> {
  const url = process.env.EVENTS_VALKEY_URL;
  const address = process.env.NOTIFICATIONS_GROUPS_TARGET ?? 'groups:9102';
  const tlsDir = process.env.NOTIFICATIONS_GROUPS_TLS_DIR ?? '/run/tls';
  if (!url || !process.env.DATABASE_URL) throw Error('Worker configuration missing');
  const membership = new ReminderMembership(address, tlsDir);
  const consumer = new PaymentReminderConsumer(url, (groupId, senderId, recipientId) =>
    membership.canDeliver(groupId, senderId, recipientId));
  await runWorker(async () => {
    await checkDatabaseReady();
    await membership.ready();
  }, () => consumer.tick(), async () => {
    consumer.close();
    membership.close();
    await closePool();
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().catch(() => {
    console.error('Payment reminder worker startup failed');
    process.exitCode = 1;
  });
}
