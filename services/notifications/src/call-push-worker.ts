import { join } from 'node:path';
import { runWorker } from '../../../packages/events/worker.js';
import { CallPushConsumer, sendCallPushes, sendMissedCalls } from './call-push.js';
import { phonePush } from './phone-push.js';
import { closePool, getPool } from './db.js';
import { EligibleMembersGrpc } from './eligible-members-grpc.js';

/** Standalone call push delivery, gated independently from the HTTP service. */
async function main() {
  const sender = phonePush();
  const url = process.env.EVENTS_VALKEY_URL;
  const address = process.env.GROUPS_MEMBERSHIP_ADDRESS;
  const directory = process.env.GROUPS_MEMBERSHIP_TLS_DIR;
  if (!sender || !url || !address || !directory || !process.env.DATABASE_URL) {
    throw Error('Call push configuration missing');
  }

  const groups = new EligibleMembersGrpc({
    address,
    caPath: join(directory, 'ca.pem'),
    certPath: join(directory, 'cert.pem'),
    keyPath: join(directory, 'key.pem'),
  });
  const members = (groupId: string, callerId: string) => groups.currentMembers(groupId, callerId, false);
  const consumer = new CallPushConsumer(url, members);
  await runWorker(async () => {
    await groups.ready();
    await getPool().query('SELECT call_id FROM call_push_deliveries LIMIT 0');
  }, async () => {
    await consumer.tick();
    // New calls ring first; a missed call is less urgent.
    const rung = await sendCallPushes(sender, members);
    return rung + await sendMissedCalls(sender);
  }, async () => {
    consumer.close();
    groups.close();
    await closePool();
  });
}
void main().catch(() => {
  console.error('Call push worker startup failed');
  process.exitCode = 1;
});
