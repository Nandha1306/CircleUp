import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { validateEventEnvelope } from '../../../packages/events/contract.js';
import { EventStream } from '../../../packages/events/stream.js';
import { transaction } from './reports.js';

const CLOSED_REASON = 'Closed automatically: an admin removed the reported photo.';

/** Media says that an admin removed a photo. */
interface PhotoRemoval {
  id: string;
  type: 'photo.removed_by_admin';
  source: string;
  occurredAt: string;
  subject: string;
  data: { groupId: string; photoId: string; actorId: string; reason: string };
}

/**
 * Allow one look at a photo and save it in the audit log, only while a report about it is open.
 * One statement does both, so an allowed look always has its audit row.
 */
export async function recordPreview(pool: Pool, adminId: string, photoId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    `INSERT INTO photo_actions(actor_id,action,photo_id)
     SELECT $1,'photo.previewed',$2::uuid
     WHERE EXISTS (
       SELECT 1 FROM reports WHERE target_type='photo' AND target_id=$2::uuid AND status='open')`,
    [adminId, photoId],
  );

  return rowCount === 1;
}

/** Save one removal in the audit log and close the open reports about the photo; false if there was nothing to do. */
export async function receivePhotoRemoval(pool: Pool, value: unknown): Promise<boolean> {
  // The stream also carries events for other services.
  if ((value as { type?: unknown } | null)?.type !== 'photo.removed_by_admin') return false;

  validateEventEnvelope(value);
  const event = value as PhotoRemoval;
  if (event.source !== 'media' || event.subject !== event.data.groupId) throw new Error('INVALID_EVENT');

  const { photoId, actorId, reason } = event.data;

  return transaction(pool, async db => {
    // The time is when the photo was removed, even if this service was down then.
    const saved = await db.query(
      `INSERT INTO photo_actions(id,actor_id,action,photo_id,reason,created_at)
       VALUES ($1,$2,'photo.removed',$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
      [event.id, actorId, photoId, reason, event.occurredAt],
    );

    // The same event again: its reports were closed the first time.
    if (!saved.rowCount) return false;

    // Reports an admin already closed by hand are not open, so their decision stays.
    await db.query(
      `WITH closed AS (
         UPDATE reports SET status='resolved'
         WHERE target_type='photo' AND target_id=$1 AND status='open' RETURNING id)
       INSERT INTO report_decisions(report_id,actor_id,decision,reason,idempotency_key)
       SELECT id,$2,'resolved',$3,$4 FROM closed`,
      [photoId, actorId, CLOSED_REASON, 'photo-removed:' + event.id],
    );

    return true;
  });
}

/** Reads Media's stream with its own consumer group, so other readers are not affected. */
export class PhotoRemovalConsumer {
  private readonly name = randomUUID();
  private readonly stream: EventStream;
  private cursor = '0-0';

  constructor(
    url: string,
    private readonly pool: Pool,
    streamName = 'media.events',
    private readonly idleMs = 60_000,
  ) {
    this.stream = new EventStream(url, streamName, 'admin-photo-removals-v1');
  }

  /** Retry unfinished entries, then read new ones; an entry is acknowledged only after it is saved. */
  async tick(): Promise<number> {
    await this.stream.ready();
    await this.stream.group();

    const stale = await this.stream.recover(this.name, this.cursor, this.idleMs);
    this.cursor = stale.cursor;

    let failed = false;
    let saved = 0;

    for (const entry of [...stale.entries, ...(await this.stream.read(this.name))]) {
      try {
        if (await receivePhotoRemoval(this.pool, JSON.parse(entry.body))) saved += 1;
        await this.stream.ack(entry.id);
      } catch {
        failed = true;
      }
    }

    if (failed) throw new Error('Photo removal pending retry');

    return saved;
  }

  /** Drop the queue connection; unfinished entries stay pending. */
  close(): void {
    this.stream.close();
  }
}
