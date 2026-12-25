import type { Pool } from 'pg';
import { createClient } from 'redis';
import { transaction } from './transaction.js';

/** Anything that can publish an event. */
export interface EventPublisher {
  ready(): Promise<void>;
  publish(event: Record<string, unknown>): Promise<void>;
}

/** Publishes Media events to the Valkey stream media.events. */
export class ValkeyEvents implements EventPublisher {
  // Shared with the worker consumer so both use identical verified TLS configuration.
  readonly client;

  /** Accept only TLS, except plaintext to this machine in local testing. */
  constructor(url: string, tls?: { ca: Buffer; cert?: Buffer; key?: Buffer }) {
    let endpoint: URL;

    try {
      endpoint = new URL(url);
    } catch {
      throw new Error('Invalid Valkey endpoint configuration');
    }

    const local =
      process.env.CIRCLEUP_LOCAL === '1' && process.env.NODE_ENV !== 'production';

    if (
      endpoint.protocol !== 'rediss:' &&
      !(
        local &&
        endpoint.protocol === 'redis:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)
      )
    ) {
      throw new Error('Valkey requires TLS; loopback plaintext is local-test only');
    }

    this.client = createClient({
      url,
      disableOfflineQueue: true,
      socket: {
        connectTimeout: 2000,
        reconnectStrategy: false,
        ...(endpoint.protocol === 'rediss:'
          ? { tls: true, rejectUnauthorized: true, ...tls }
          : {}),
      }
    });

    // Never log a connection error containing credentials or provider details.
    this.client.on('error', () => {});
  }

  /** Connect on first use. */
  private async connect() {
    if (!this.client.isOpen) await this.client.connect();
  }

  /** Fail if Valkey does not answer within 2 seconds. */
  async ready() {
    await this.connect();

    await this.client
      .withCommandOptions({ abortSignal: AbortSignal.timeout(2000) })
      .ping();
  }

  /** Append one event to the stream. */
  async publish(event: Record<string, unknown>) {
    await this.connect();

    // One producer stream, stable envelope IDs, no MAXLEN that could silently
    // discard pending work. Consumer deduplication belongs in the MO-A04 worker.
    await this.client
      .withCommandOptions({ abortSignal: AbortSignal.timeout(3000) })
      .xAdd('media.events', '*', { event: JSON.stringify(event) });
  }

  /** Drop the connection on shutdown. */
  async close() {
    if (this.client.isOpen) this.client.destroy();
  }
}

/** Sends events saved in the database outbox table to Valkey. */
export class OutboxDispatcher {
  /** The publisher is passed in, so tests can replace Valkey. */
  constructor(
    private pool: Pool,
    private publisher: EventPublisher
  ) {}

  /** Fail if the publisher is unavailable. */
  async ready() {
    await this.publisher.ready();
  }

  /** Publish a batch of unsent events and mark them sent. */
  async flush(limit = 50, eventIds?: string[]) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new Error('Invalid outbox batch limit');
    }

    return transaction(this.pool, async client => {
      // Multiple API/dispatcher instances may run safely. Locks are held while
      // bounded publisher calls run; another instance skips this entire batch.
      const rows = await client.query(
        `SELECT id, event FROM media.outbox WHERE published_at IS NULL
        AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[])) ORDER BY created_at, id LIMIT $1 FOR UPDATE SKIP LOCKED`,
        [limit, eventIds ?? null]
      );

      for (const row of rows.rows) {
        await this.publisher.publish(row.event);

        await client.query('UPDATE media.outbox SET published_at = now() WHERE id = $1', [
          row.id
        ]);
      }

      // A DB commit failure after XADD may cause redelivery with the same event
      // ID. This is at-least-once delivery, not a distributed exactly-once claim.
      return rows.rowCount ?? 0;
    });
  }
}
