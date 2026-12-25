import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

/** Give each process distinct pending ownership while logical receipt/group names stay fixed. */
export function workerName(): string {
  return `${hostname()}-${process.pid}-${randomUUID()}`;
}

/** Bound idle/retry waits and stop immediately on signals; never log raw event or connection data. */
export async function runWorker(
  initialize: () => Promise<void>,
  tick: () => Promise<number>,
  close: () => Promise<void>,
): Promise<void> {
  const stop = new AbortController();
  const shutdown = () => stop.abort();

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  let lastStatus = '';

  try {
    while (!stop.signal.aborted) {
      try {
        await initialize();
        const processed = await tick();

        if (lastStatus !== 'healthy' || processed > 0) {
          console.log(JSON.stringify({ status: 'healthy', processed }));
        }

        lastStatus = 'healthy';
      } catch {
        if (lastStatus !== 'retrying') {
          console.error(
            JSON.stringify({ status: 'retrying', code: 'EVENT_WORKER_UNAVAILABLE' })
          );
        }

        lastStatus = 'retrying';
      }

      await delay(500, undefined, { signal: stop.signal }).catch(() => {});
    }
  } finally {
    process.removeListener('SIGINT', shutdown);
    process.removeListener('SIGTERM', shutdown);
    await close();
  }
}
