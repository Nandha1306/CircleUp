import { runWorker } from '../../../../packages/events/worker.js';
import { createIdentityPool } from '../registration/database.js';
import { announceNewAdults } from './turning-18.js';

// Birthdays change once a day, so checking every minute is often enough.
const CHECK_EVERY_MS = 60_000;

/** Writes "you are now 18" events to the outbox; the Identity publisher sends them. */
async function main(): Promise<void> {
  const pool = createIdentityPool();
  let nextCheck = 0;

  pool.on('error', () => console.error('Turning 18 database unavailable'));

  await runWorker(
    async () => {
      await pool.query('SELECT event_id FROM identity.adult_notices LIMIT 0');
    },
    async () => {
      if (Date.now() < nextCheck) return 0;

      const announced = await announceNewAdults(pool);
      // After a batch, look again at once in case more members are waiting.
      if (announced === 0) nextCheck = Date.now() + CHECK_EVERY_MS;

      return announced;
    },
    async () => {
      await pool.end();
    },
  );
}

void main().catch(() => {
  console.error('Turning 18 worker startup failed');
  process.exitCode = 1;
});
