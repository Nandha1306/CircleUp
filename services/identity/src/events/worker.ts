import { EventStream } from '../../../../packages/events/stream.js';
import { runWorker } from '../../../../packages/events/worker.js';
import { createIdentityPool } from '../registration/database.js';
import { OutboxRepository } from './repository.js';
import { OutboxPublisher, publishPolicy } from './publisher.js';

/** Run separately from HTTP: a broker outage cannot block a committed logout response. */
async function main(): Promise<void> {
  if (!process.env.EVENTS_VALKEY_URL) throw new Error('Event transport configuration missing');
  const stream = new EventStream(process.env.EVENTS_VALKEY_URL);
  const pool = createIdentityPool();

  pool.on('error', () => console.error('Identity publisher database unavailable'));
  const repository = new OutboxRepository(pool);
  const publisher = new OutboxPublisher(repository, stream);

  await runWorker(
    async () => {
      await repository.ready();
      await stream.ready();
    },
    async () => {
      const count = await publisher.tick();

      await publishPolicy(pool, stream);

      return count;
    },
    async () => {
      stream.close();
      await pool.end();
    },
  );
}

void main().catch(() => {
  console.error('Identity publisher configuration failed');
  process.exitCode = 1;
});
