import pg from 'pg';
import { pathToFileURL } from 'node:url';
import { EventStream } from './stream.js';
import { ProducerOutbox, type Producer } from './producer.js';
import { runWorker } from './worker.js';

/** Run one owner-specific publisher; no worker reads another service's private database. */
async function main(): Promise<void> {
  const source = process.argv[2] as Producer;
  if (!['groups', 'location', 'calls', 'expenses', 'events'].includes(source)) throw new Error('Producer required');
  const url = source === 'groups' ? process.env.DATABASE_URL : process.env[`${source.toUpperCase()}_DATABASE_URL`];
  if (!url || !process.env.EVENTS_VALKEY_URL) throw new Error('Producer configuration missing');
  const pool = new pg.Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 2000, statement_timeout: 5000 });
  pool.on('error', () => console.error('Producer database unavailable'));
  const stream = new EventStream(process.env.EVENTS_VALKEY_URL, `${source}.events`);
  const outbox = new ProducerOutbox(pool, source);
  await runWorker(async () => { await outbox.ready(); await stream.ready(); },
    () => outbox.tick(body => stream.publish(body)), async () => { stream.close(); await pool.end(); });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().catch(() => { console.error('Event producer startup failed'); process.exitCode = 1; });
}
