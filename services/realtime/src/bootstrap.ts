import { readFileSync } from 'node:fs';
import { importSPKI } from 'jose';
import { PublicActorVerifier } from './auth.js';
import { realtimePool } from './events/database.js';
import { MembershipClient } from './membership.js';
import { revocationLookup, TicketService, ValkeyTickets } from './tickets.js';
import type { RealtimeDependencies } from './routes.js';
import { ValkeyReplay } from './replay.js';

/** Compose public-key verification and service-owned providers without implicit migration. */
export async function configuredDependencies(): Promise<RealtimeDependencies> {
  const webOrigin = new URL(process.env.REALTIME_WEB_ORIGIN ?? '').origin;

  if (!webOrigin.startsWith('https://')) throw new Error('HTTPS browser origin required');

  const publicKey = await importSPKI(
    readFileSync(process.env.REALTIME_PUBLIC_KEY_FILE ?? '', 'utf8'),
    'ES256'
  );

  const verifier = new PublicActorVerifier({
    publicKey,
    issuer: process.env.REALTIME_TOKEN_ISSUER ?? '',
    audience: process.env.REALTIME_TOKEN_AUDIENCE ?? '',
    keyId: process.env.REALTIME_TOKEN_KEY_ID ?? '',
  });

  const pool = realtimePool();

  pool.on('error', () => console.error('Realtime database unavailable'));
  let storage: ValkeyTickets | undefined;
  let membership: MembershipClient | undefined;
  let replay: ValkeyReplay | undefined;

  try {
    storage = new ValkeyTickets(process.env.REALTIME_TICKETS_URL ?? '');
    membership = MembershipClient.configured();

    replay = new ValkeyReplay(
      process.env.REALTIME_REPLAY_URL ?? process.env.REALTIME_TICKETS_URL ?? ''
    );

    const tickets = new TicketService(storage, revocationLookup(pool));
    const ticketStorage = storage;
    const membershipProvider = membership;
    const replayStore = replay;

    return {
      verifier,
      tickets,
      membership,
      webOrigin,
      replay,
      ready: async () => {
        await ticketStorage.ready();
        await replayStore.ready();
        await pool.query('SELECT session_id FROM realtime.revoked_sessions LIMIT 0');
        await membershipProvider.ready();
      },
      close: async () => {
        ticketStorage.close();
        replayStore.close();
        membershipProvider.close();
        await pool.end();
      },
    };
  } catch (error) {
    storage?.close();
    membership?.close();
    replay?.close();
    await pool.end();
    throw error;
  }
}
