import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createMediaPool } from './database.js';
import { FilePrivateObjects } from './objects.js';
import { S3PrivateObjects } from './s3-objects.js';
import { ValkeyEvents, OutboxDispatcher } from './outbox.js';
import { ImageWorker } from './image-worker.js';
import { ImageConsumer } from './image-consumer.js';

/** Connect the image worker and keep processing jobs until it is told to stop. */
async function main() {
  const file = (name: string) => (process.env[name] ? readFileSync(process.env[name]!) : undefined);
  // File storage requires an explicit local opt-in. Deployed workers need S3
  // and verified TLS queue credentials, independently of API demo authorization.
  if (
    !process.env.MEDIA_S3_ENDPOINT &&
    !(process.env.CIRCLEUP_LOCAL === '1' && process.env.NODE_ENV !== 'production')
  )
    throw new Error('Configure private object storage');
  if (!process.env.MEDIA_VALKEY_URL) throw new Error('Configure Valkey');

  const objects = process.env.MEDIA_S3_ENDPOINT
    ? new S3PrivateObjects({
        endpoint: process.env.MEDIA_S3_ENDPOINT,
        bucket: process.env.MEDIA_S3_BUCKET ?? '',
        region: process.env.AWS_REGION ?? 'us-east-1',
        ca: file('MEDIA_S3_CA_FILE'),
      })
    : new FilePrivateObjects(process.env.MEDIA_OBJECT_ROOT ?? '.tmp/media-objects');

  const events = new ValkeyEvents(
    process.env.MEDIA_VALKEY_URL,
    process.env.MEDIA_VALKEY_CA_FILE
      ? {
          ca: readFileSync(process.env.MEDIA_VALKEY_CA_FILE),
          cert: file('MEDIA_VALKEY_CERT_FILE'),
          key: file('MEDIA_VALKEY_KEY_FILE'),
        }
      : undefined,
  );

  const pool = createMediaPool();
  pool.on('error', () => console.error('Worker database unavailable'));
  const worker = new ImageWorker(pool, objects);
  const consumer = new ImageConsumer(pool, events, worker, randomUUID());
  const outbox = new OutboxDispatcher(pool, events);
  let stopping = false;

  process.once('SIGINT', () => {
    stopping = true;
  });

  process.once('SIGTERM', () => {
    stopping = true;
  });

  try {
    await consumer.ready();
    console.log('Image worker ready');

    while (!stopping && !process.argv.includes('--check')) {
      try {
        await events.ready();
        await consumer.tick();
        await outbox.flush();
      } catch {
        console.error('Worker dependency unavailable; unacknowledged work retained');
      }

      await new Promise(resolve => setTimeout(resolve, 250));
    }
  } finally {
    await events.close();
    if (objects instanceof S3PrivateObjects) objects.close();
    await pool.end();
  }
}

void main().catch(() => {
  console.error(
    'Image worker failed readiness; check migrations and private storage/Valkey configuration',
  );

  process.exitCode = 1;
});
