import { runWorker, workerName } from '../../../packages/events/worker.js';
import { resolveMailer } from './brevo.js';
import { checkDatabaseReady, closePool } from './db.js';
import { InviteEmails, inviteLetters, webAddress } from './invite-emails.js';
import { runStreamDelivery } from './stream.js';

/** Standalone invitation email worker; does not start HTTP. */
async function main(): Promise<void> {
  const local = process.env.CIRCLEUP_LOCAL === '1' && process.env.NODE_ENV === 'development';

  // Without a provider the worker waits quietly instead of restarting again and again.
  if (!process.env.BREVO_API_KEY && !local) {
    console.log('Invitation emails are off: no mail provider is configured');
    const idle = setInterval(() => {}, 60_000);
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => clearInterval(idle));
    return;
  }

  const valkeyUrl = process.env.EVENTS_VALKEY_URL;
  const groupsAddress = process.env.GROUPS_MEMBERSHIP_ADDRESS;
  const tlsDir = process.env.GROUPS_MEMBERSHIP_TLS_DIR;

  if (!process.env.DATABASE_URL || !valkeyUrl || !groupsAddress || !tlsDir) {
    throw Error('configuration_missing');
  }

  const mail = resolveMailer();
  const web = webAddress(process.env.MEMBER_WEB_ORIGIN);
  const invites = new InviteEmails(groupsAddress, tlsDir);
  const stop = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort());

  // One "tick" runs until shutdown or a failure; runWorker then checks readiness and starts again.
  await runWorker(
    async () => {
      await checkDatabaseReady();
      await invites.ready();
    },
    async () => {
      await runStreamDelivery(
        valkeyUrl,
        workerName(),
        // Groups knows only an address here, so there is no member inbox row to add.
        { kind: 'invite.created', recipient: async () => undefined, resolve: inviteLetters(id => invites.find(id), web), mail },
        stop.signal,
      );
      return 0;
    },
    async () => {
      invites.close();
      await closePool();
    },
  );
}

void main().catch(() => {
  console.error('Invitation email worker startup failed');
  process.exitCode = 1;
});
