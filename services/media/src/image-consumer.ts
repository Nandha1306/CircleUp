import type { Pool } from 'pg';
import type { ValkeyEvents } from './outbox.js';
import type { ImageWorker, PhotoJob } from './image-worker.js';

const group = 'media-image-worker-v1';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Check one queue message and return it only if it is an image job. */
export function parsePhotoJob(raw: string): PhotoJob | undefined {
  if (Buffer.byteLength(raw) > 16_384) throw new Error('Oversize event');
  const event = JSON.parse(raw);
  // Other Media event types share this stream and are not image jobs.
  if (event.type !== 'photo.submitted') return undefined;
  if (
    event.source !== 'media' ||
    event.version !== 1 ||
    !uuid.test(event.id ?? '') ||
    !uuid.test(event.data?.groupId ?? '') ||
    !uuid.test(event.data?.photoId ?? '') ||
    event.subject !== event.data.groupId ||
    typeof event.requestId !== 'string' ||
    !event.requestId.length ||
    event.requestId.length > 512
  )
    throw new Error('Invalid photo event');
  return event;
}

/** Takes image jobs from the queue and retries failed ones. */
export class ImageConsumer {
  private cursor = '0-0';
  constructor(
    private pool: Pool,
    private events: ValkeyEvents,
    private worker: ImageWorker,
    private name: string,
  ) {}

  /** Send one queue command with a time limit. */
  private command(args: string[]) {
    return this.events.client
      .withCommandOptions({ abortSignal: AbortSignal.timeout(3000) })
      .sendCommand(args);
  }

  /** Check the queue and worker, and create the consumer group if it is missing. */
  async ready() {
    await this.worker.ready();
    await this.events.ready();

    try {
      await this.command(['XGROUP', 'CREATE', 'media.events', group, '0', 'MKSTREAM']);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith('BUSYGROUP')) throw error;
    }
  }

  /** Process one job, starting with work another worker left unfinished. */
  async tick() {
    // Scan abandoned work before new entries. Cursor progression avoids starving
    // entries beyond the first page; a minute allows normal decoding to finish.
    const claimed = (await this.command([
      'XAUTOCLAIM',
      'media.events',
      group,
      this.name,
      '60000',
      this.cursor,
      'COUNT',
      '1',
    ])) as unknown as [string, [string, string[]][]];

    this.cursor = claimed[0];
    let messages = claimed[1];

    if (!messages.length) {
      const fresh = (await this.command([
        'XREADGROUP',
        'GROUP',
        group,
        this.name,
        'COUNT',
        '1',
        'STREAMS',
        'media.events',
        '>',
      ])) as unknown as
        | [string, [string, string[]][]][]
        | Record<string, [string, string[]][]>
        | null;

      // RESP3 maps are decoded to plain objects by node-redis; older RESP2
      // servers return the nested array shape. Both carry the same raw fields.
      messages = Array.isArray(fresh)
        ? (fresh[0]?.[1] ?? [])
        : fresh
          ? (Object.values(fresh)[0] ?? [])
          : [];
    }

    for (const [id, fields] of messages) await this.handle(id, fields);
    return messages.length;
  }

  /** Process one message, and set it aside after five failed attempts. */
  private async handle(id: string, fields: string[]) {
    let job: PhotoJob | undefined;

    try {
      const index = fields.indexOf('event');
      if (index < 0 || !fields[index + 1]) throw new Error('Missing event');
      job = parsePhotoJob(fields[index + 1]);
      if (job) await this.worker.process(job);
    } catch {
      // Persist attempts across restarts without copying image data, tokens or
      // provider errors. Retries are eventually reclaimed from the pending list.
      const failure = await this.pool.query(
        `INSERT INTO media.worker_failures(message_id,attempts) VALUES($1,1)
        ON CONFLICT(message_id) DO UPDATE SET attempts=media.worker_failures.attempts+1,updated_at=now()
        RETURNING attempts`,
        [id],
      );

      if (failure.rows[0].attempts < 5) return;

      // DLQ redelivery can repeat after an ACK outage; sourceMessageId is stable.
      await this.command([
        'XADD',
        'media.events.dead',
        '*',
        'sourceMessageId',
        id,
        'reason',
        'IMAGE_JOB_FAILED',
        'attempts',
        String(failure.rows[0].attempts),
      ]);

      // Before the ACK: if this fails, the message stays pending and is tried again.
      if (job) await this.worker.fail(job);

      await this.pool.query(
        'UPDATE media.worker_failures SET dead_lettered=true WHERE message_id=$1',
        [id],
      );
    }

    // Process committed its receipt/outcome before this ACK. A lost ACK safely
    // replays via PostgreSQL deduplication; never acknowledge an unfinished job.
    await this.command(['XACK', 'media.events', group, id]);
  }
}
