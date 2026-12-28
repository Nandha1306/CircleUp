import { EventStream } from '../../../packages/events/stream.js';
import { runWorker } from '../../../packages/events/worker.js';
import { realtimePool } from './events/database.js';
import { ValkeyReplay } from './replay.js';
import { GroupFeed, groupFeedName } from './group-feed.js';

/** Project owner policy and group events separately from HTTP and account revocation. */
async function main(): Promise<void> {
  if (!process.env.EVENTS_VALKEY_URL) throw new Error('Event transport missing');
  const pool = realtimePool();
  pool.on('error', () => console.error('Group feed database unavailable'));
  const replay = new ValkeyReplay(process.env.REALTIME_REPLAY_URL ?? process.env.REALTIME_TICKETS_URL ?? '');
  const streams = (['groups', 'location', 'identity', 'media', 'calls', 'events', 'expenses'] as const).map(source => {
    // Media may publish to its own queue; without that setting it shares the events queue.
    const url = (source === 'media' && process.env.MEDIA_VALKEY_URL) || process.env.EVENTS_VALKEY_URL!;
    const stream = new EventStream(url, `${source}.events`, groupFeedName);
    return { stream, feed: new GroupFeed(source, stream, replay, pool) };
  });
  await runWorker(async () => {
    await pool.query('SELECT entry_id FROM realtime.delivery_failures LIMIT 0');
    await replay.ready();
    for (const { stream } of streams) { await stream.ready(); await stream.group(); }
  }, async () => {
    let count = 0;
    for (const { feed } of streams) count += await feed.tick();
    return count;
  }, async () => {
    for (const { stream } of streams) stream.close();
    replay.close(); await pool.end();
  });
}

void main().catch(() => { console.error('Group feed startup failed'); process.exitCode = 1; });
