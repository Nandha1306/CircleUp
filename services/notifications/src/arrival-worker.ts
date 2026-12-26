import { runWorker } from '../../../packages/events/worker.js';
import { ArrivalChecks } from './arrival-checks.js';
import { ArrivalConsumer } from './arrival-consumer.js';
import { listEligibleGroupMembers } from './arrival.js';
import { checkDatabaseReady, closePool } from './db.js';

/** Run arrival delivery as its own process, without starting HTTP. */
async function main(): Promise<void> {
  const url = process.env.EVENTS_VALKEY_URL;

  if (!url || !process.env.DATABASE_URL) throw Error('Worker configuration missing');

  const checks = new ArrivalChecks({
    location: process.env.NOTIFICATIONS_LOCATION_TARGET ?? 'location:9105',
    groups: process.env.NOTIFICATIONS_GROUPS_TARGET ?? 'groups:9102',
    identity: process.env.MEMBER_IDENTITY_TARGET ?? 'identity:9101',
    tlsDirectory: process.env.NOTIFICATIONS_GROUPS_TLS_DIR ?? '/run/tls',
  });
  const consumer = new ArrivalConsumer(url, listEligibleGroupMembers, checks);

  await runWorker(checkDatabaseReady, () => consumer.tick(), async () => {
    consumer.close();
    checks.close();
    await closePool();
  });
}

void main().catch(() => {
  console.error('Arrival worker startup failed');
  process.exitCode = 1;
});
