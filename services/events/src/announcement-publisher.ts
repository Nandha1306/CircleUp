import pg from 'pg';
import { EventStream } from '../../../packages/events/stream.js';
import { runWorker } from '../../../packages/events/worker.js';
import { EventAnnouncementOutbox } from './outbox.js';

async function main() {
  const connectionString = process.env.EVENTS_DATABASE_URL;
  const url = process.env.EVENTS_VALKEY_URL;
  if (!connectionString || !url) throw Error('configuration_missing');

  const stream = new EventStream(url, 'events.events');
  const pool = new pg.Pool({
    connectionString,
    max: 5,
    connectionTimeoutMillis: 2000,
    statement_timeout: 5000,
  });
  pool.on('error', () => console.error('Announcement database unavailable'));
  const outbox = new EventAnnouncementOutbox(pool);

  await runWorker(
    async () => {
      await outbox.ready();
      await stream.ready();
    },
    async () => {
      // The outbox records retry times per row. Surface a partial batch failure too.
      let published = 0;
      const claimed = await outbox.tick(async body => {
        await stream.publish(body);
        published++;
      }, 'announcements');
      if (published !== claimed) throw Error('Announcement publication pending retry');
      return published;
    },
    async () => {
      stream.close();
      await pool.end();
    },
  );
}

void main().catch(() => {
  console.error('Announcement publisher startup failed');
  process.exitCode = 1;
});
