import { EventStream } from '../../../../packages/events/stream.js';
import { runWorker, workerName } from '../../../../packages/events/worker.js';
import { realtimePool } from './database.js';
import { RevocationRepository } from './repository.js';
import { RevocationConsumer } from './consumer.js';

/** Persist revocations for NA-A04; this worker does not yet disconnect sockets or issue tickets. */
async function main(): Promise<void> {
  if (!process.env.EVENTS_VALKEY_URL) {
    throw new Error('Event transport configuration missing');
  }

  const stream = new EventStream(process.env.EVENTS_VALKEY_URL);
  const pool = realtimePool();

  pool.on('error', () => console.error('Realtime consumer database unavailable'));
  const repository = new RevocationRepository(pool);
  const consumer = new RevocationConsumer(repository, stream, workerName());

  await runWorker(
    async () => {
      await repository.ready();
      await stream.ready();
      await stream.group();
    },
    () => consumer.tick(),
    async () => {
      stream.close();
      await pool.end();
    }
  );
}

void main().catch(() => {
  console.error('Realtime consumer configuration failed');
  process.exitCode = 1;
});
