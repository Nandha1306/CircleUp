import { join } from 'node:path';
import { runWorker } from '../../../packages/events/worker.js';
import { ActivityConsumer } from './activity.js';
import { closePool, getPool } from './db.js';
import { EligibleMembersGrpc } from './eligible-members-grpc.js';
import { IdentityActivityGrpc } from './identity-activity-grpc.js';

/** Standalone consumer for expense, payment and photo notices; does not start HTTP. */
async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  const valkeyUrl = process.env.EVENTS_VALKEY_URL;
  const groupsAddress = process.env.GROUPS_MEMBERSHIP_ADDRESS;
  const tlsDir = process.env.GROUPS_MEMBERSHIP_TLS_DIR;
  const identityAddress = process.env.MEMBER_IDENTITY_TARGET;
  const identityTlsDir = process.env.IDENTITY_NOTIFICATION_TLS_DIR;

  if (!databaseUrl || !valkeyUrl || !groupsAddress || !tlsDir || !identityAddress || !identityTlsDir) {
    throw Error('configuration_missing');
  }

  const members = new EligibleMembersGrpc({
    address: groupsAddress,
    caPath: join(tlsDir, 'ca.pem'),
    certPath: join(tlsDir, 'cert.pem'),
    keyPath: join(tlsDir, 'key.pem'),
  });
  const identity = new IdentityActivityGrpc({
    address: identityAddress,
    caPath: join(identityTlsDir, 'ca.pem'),
    certPath: join(identityTlsDir, 'cert.pem'),
    keyPath: join(identityTlsDir, 'key.pem'),
  });
  const consumers = (['expenses', 'media', 'groups'] as const).map(source => new ActivityConsumer(
    // Media has its own queue setting; without it, both streams share the events queue.
    (source === 'media' && process.env.MEDIA_VALKEY_URL) || valkeyUrl,
    source,
    (groupId, causedBy) => members.currentMembers(groupId, causedBy),
    source === 'groups'
      ? {
          isOwner: (groupId, userId) => members.isOwner(groupId, userId),
          parents: childId => identity.parents(childId),
          inviteRecipient: async inviteId => {
            const email = await members.inviteRecipient(inviteId);
            return email ? identity.accountForEmail(email) : undefined;
          },
        }
      : {},
  ));

  await runWorker(
    async () => {
      await Promise.all([
        members.ready(),
        identity.ready(),
        getPool().query(
          'SELECT n.event_id, p.muted_group_ids FROM notifications n, notification_preferences p LIMIT 0',
        ),
      ]);
    },
    async () => {
      // Wait for both streams, so a failure in one never overlaps the next round of the other.
      const results = await Promise.allSettled(consumers.map(consumer => consumer.tick()));
      let added = 0;
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason;
        added += result.value;
      }
      return added;
    },
    async () => {
      for (const consumer of consumers) consumer.close();
      members.close();
      identity.close();
      await closePool();
    },
  );
}

void main().catch(() => {
  console.error('Activity notice worker startup failed');
  process.exitCode = 1;
});
