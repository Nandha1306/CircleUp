// Test-only crash injection. Production worker entry points expose no crash environment flag.
import { EventStream } from '../../packages/events/stream.js';
import { createIdentityPool } from '../../services/identity/src/registration/database.js';
import { OutboxRepository } from '../../services/identity/src/events/repository.js';
import { OutboxPublisher } from '../../services/identity/src/events/publisher.js';
import { realtimePool } from '../../services/realtime/src/events/database.js';
import { RevocationRepository } from '../../services/realtime/src/events/repository.js';
import { RevocationConsumer } from '../../services/realtime/src/events/consumer.js';

const stream = new EventStream(process.env.EVENTS_VALKEY_URL!);
const producer = process.argv[2] === 'publish';
const pool = producer ? createIdentityPool() : realtimePool();
try {
  await stream.ready();
  if (producer) {
    await new OutboxPublisher(new OutboxRepository(pool), stream).tick(async (claim) => {
      if (process.env.CRASH_EVENT_ID === claim.id) process.exit(71);
    });
  } else {
    await stream.group();
    const repository = new RevocationRepository(pool);
    const apply = repository.apply.bind(repository);
    repository.apply = (event) => apply(event, async () => {
      if (process.env.BEFORE_COMMIT_EVENT_ID === event.id) process.exit(73);
    });
    await new RevocationConsumer(repository, stream, `child-${process.pid}`, 0).tick(async (entry) => {
      if (process.env.CRASH_EVENT_ID === JSON.parse(entry.body).id) process.exit(72);
    });
  }
} finally {
  stream.close();
  await pool.end();
}
