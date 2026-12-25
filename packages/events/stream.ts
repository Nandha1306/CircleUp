import Redis from 'ioredis';
import { readFileSync } from 'node:fs';

export const identityStream = 'identity.events';
export const revocationGroup = 'realtime-revocations-v1';
export const deadLetterStream = 'identity.events.dead-letter';

/** One Valkey stream entry: its id and the event JSON text. */
export interface StreamEntry {
  id: string;
  body: string;
}

/** Own a bounded non-blocking Valkey connection; polling never blocks control/ACK commands. */
export class EventStream {
  private readonly client: Redis;

  /** TLS is mandatory outside explicitly opted-in loopback fixtures; raw errors are never logged. */
  constructor(
    url: string,
    private readonly streamName = identityStream,
    private readonly groupName = revocationGroup
  ) {
    const address = new URL(url);

    const fixture =
      process.env.EVENTS_LOCAL_FIXTURE === '1' &&
      process.env.NODE_ENV !== 'production' &&
      ['127.0.0.1', 'localhost'].includes(address.hostname);

    if (address.protocol !== 'rediss:' && !(fixture && address.protocol === 'redis:')) {
      throw new Error(
        'Event transport requires TLS or an explicit non-production loopback fixture'
      );
    }

    this.client = new Redis(url, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
      connectTimeout: 2000,
      commandTimeout: 2000,
      ...(address.protocol === 'rediss:'
        ? {
            tls: {
              servername: address.hostname,
              rejectUnauthorized: true,
              ...(process.env.EVENTS_CA_FILE
                ? { ca: readFileSync(process.env.EVENTS_CA_FILE) }
                : {}),
            }
          }
        : {}),
    });

    // Workers report a safe category, never raw connection errors containing credential context.
    this.client.on('error', () => {});
  }

  /** Reconnect explicitly after an outage rather than accumulating an unbounded offline queue. */
  async ready(): Promise<void> {
    if (this.client.status === 'wait' || this.client.status === 'end') {
      await this.client.connect();
    }

    await this.client.ping();
  }

  /** Publish the persisted body; the business UUID remains inside it, distinct from this entry ID. */
  async publish(body: string): Promise<string> {
    return await this.client.xadd(this.streamName, '*', 'event', body) as string;
  }

  /** Start a new projection at retained history; existing group progress is never reset. */
  async group(): Promise<void> {
    try {
      await this.client.xgroup(
        'CREATE',
        this.streamName,
        this.groupName,
        '0',
        'MKSTREAM'
      );
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith('BUSYGROUP')) {
        throw error;
      }
    }
  }

  /** Parse bounded stream fields, treating an absent payload as an invalid event for quarantine. */
  private entries(rows: [string, string[]][]): StreamEntry[] {
    return rows.map(([id, fields]) => {
      const index = fields.indexOf('event');
      return { id, body: index < 0 ? '' : fields[index + 1] ?? '' };
    });
  }

  /** Read new entries without BLOCK; the worker's abortable idle wait controls polling. */
  async read(consumer: string): Promise<StreamEntry[]> {
    const result = await this.client.call(
      'XREADGROUP',
      'GROUP',
      this.groupName,
      consumer,
      'COUNT',
      20,
      'STREAMS',
      this.streamName,
      '>'
    ) as [string, [string, string[]][]][] | null;

    return this.entries(result?.[0]?.[1] ?? []);
  }

  /** Advance the recovery cursor so large pending lists do not starve later abandoned entries. */
  async recover(consumer: string, cursor: string, idleMs: number) {
    const result = await this.client.call(
      'XAUTOCLAIM',
      this.streamName,
      this.groupName,
      consumer,
      idleMs,
      cursor,
      'COUNT',
      20
    ) as [string, [string, string[]][], string[]];

    return { cursor: result[0], entries: this.entries(result[1]) };
  }

  /** Acknowledge only after consumer persistence or confirmed dead-letter preservation. */
  async ack(id: string): Promise<void> {
    await this.client.xack(this.streamName, this.groupName, id);
  }

  /** Preserve a bounded failed body before ACK; duplicates here retain the same original identity. */
  async deadLetter(entry: StreamEntry): Promise<void> {
    if (Buffer.byteLength(entry.body) > 16_384) {
      // Keep the original pending instead of losing an oversized body through truncation.
      throw new Error('OVERSIZED_EVENT_REQUIRES_OPERATOR');
    }

    await this.client.xadd(
      `${this.streamName}.dead-letter`,
      '*',
      'originalEntryId',
      entry.id,
      'consumer',
      this.groupName,
      'reason',
      'PROCESSING_EXHAUSTED',
      'event',
      entry.body
    );
  }

  /** Destroy the bounded connection on shutdown; unacknowledged entries stay recoverable. */
  close(): void {
    this.client.disconnect();
  }
}
