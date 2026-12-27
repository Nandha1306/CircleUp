import { join } from 'node:path';
import { runWorker } from '../../../packages/events/worker.js';
import { closePool, getPool } from './db.js';
import { EligibleMembersGrpc } from './eligible-members-grpc.js';
import { PollInboxConsumer } from './poll-inbox.js';

/** Standalone consumer for poll.closed inbox notifications; does not start HTTP. */
async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  const valkeyUrl = process.env.EVENTS_VALKEY_URL;
  const groupsAddress = process.env.GROUPS_MEMBERSHIP_ADDRESS;
  const tlsDir = process.env.GROUPS_MEMBERSHIP_TLS_DIR;

  if (!databaseUrl || !valkeyUrl || !groupsAddress || !tlsDir) {
    throw Error('configuration_missing');
  }

  const members = new EligibleMembersGrpc({
    address: groupsAddress,
    caPath: join(tlsDir, 'ca.pem'),
    certPath: join(tlsDir, 'cert.pem'),
    keyPath: join(tlsDir, 'key.pem'),
  });
  const consumer = new PollInboxConsumer(
    valkeyUrl,
    (groupId, causedBy) => members.currentMembers(groupId, causedBy),
  );

  await runWorker(
    async () => {
      await Promise.all([
        members.ready(),
        getPool().query(
          'SELECT n.poll_id, r.envelope_id FROM notifications n, poll_closure_receipts r LIMIT 0',
        ),
      ]);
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
  console.error('Poll inbox worker startup failed');
  process.exitCode = 1;
});
