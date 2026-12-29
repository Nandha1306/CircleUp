import { join } from 'node:path';
import { runWorker } from '../../../packages/events/worker.js';
import { AnnouncementConsumer } from './announcements.js';
import { closePool, getPool } from './db.js';
import { EligibleMembersGrpc } from './eligible-members-grpc.js';

async function main() {
  const url = process.env.EVENTS_VALKEY_URL;
  const address = process.env.GROUPS_MEMBERSHIP_ADDRESS;
  const tlsDir = process.env.GROUPS_MEMBERSHIP_TLS_DIR;

  if (!process.env.DATABASE_URL || !url || !address || !tlsDir) {
    throw Error('configuration_missing');
  }

  const members = new EligibleMembersGrpc({
    address,
    caPath: join(tlsDir, 'ca.pem'),
    certPath: join(tlsDir, 'cert.pem'),
    keyPath: join(tlsDir, 'key.pem'),
  });
  const consumer = new AnnouncementConsumer(
    url,
    (groupId, causedBy) => members.currentMembers(groupId, causedBy),
    // Events checked the reminder against its schedule just before publishing it.
    // shortcut: an event cancelled in these ten minutes, while this worker is behind, still reminds;
    // ask Events over gRPC here if that ever matters.
    async (_data, publishedAt) => Date.now() - publishedAt < 10 * 60_000,
  );

  await runWorker(
    async () => {
      await getPool().query(`
        SELECT r.envelope_id, q.envelope_id, n.group_id, p.muted_group_ids
        FROM announcement_receipts r, announcement_sender_quarantine q,
             notifications n, notification_preferences p LIMIT 0
      `);
      await members.ready();
    },
    () => consumer.tick(),
    async () => {
      consumer.close();
      members.close();
      await closePool();
    },
  );
}

void main().catch(() => {
  console.error('Announcement consumer startup failed');
  process.exitCode = 1;
});
