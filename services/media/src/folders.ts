import { createHash, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { MediaError } from './errors.js';
import { PolicyStore, type PolicyContext } from './policies.js';
import { lockPolicies, transaction } from './transaction.js';

type Folder = {
  id: string;
  group_id: string;
  name: string;
  cover_photo_id: string | null;
  created_at: Date;
};
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Convert a database row to the public folder shape. */
const view = (row: Folder) => ({
  id: row.id,
  groupId: row.group_id,
  name: row.name,
  coverPhotoId: row.cover_photo_id,
  createdAt: row.created_at.toISOString(),
});

/** Stores album folders, their covers and the photos inside them. */
export class FolderStore {
  constructor(private pool: Pool) {}

  async ready() {
    await this.pool.query('SELECT id FROM media.folders LIMIT 0');
  }

  /** Refuse folder reads when media is turned off for this circle. */
  private async enabled(group: string, context: PolicyContext) {
    const client = await this.pool.connect();

    try {
      if (!(await new PolicyStore(this.pool).effective(client, context)).enabled) {
        throw new MediaError(403, 'MEDIA_DISABLED', 'Media is unavailable');
      }
    } finally {
      client.release();
    }
  }

  /** List one page of folders. */
  async list(group: string, context: PolicyContext, limit: number, cursor?: string) {
    await this.enabled(group, context);
    let at: string | null = null;
    let id: string | null = null;

    if (cursor) {
      try {
        if (cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error();
        const value = JSON.parse(Buffer.from(cursor, 'base64url').toString());
        if (
          value.group !== group ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.id) ||
          typeof value.at !== 'string' ||
          !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(value.at) ||
          !Number.isFinite(Date.parse(value.at)) ||
          new Date(value.at).toISOString().slice(0, 19) !== value.at.slice(0, 19)
        )
          throw new Error();
        at = value.at;
        id = value.id;
      } catch {
        throw new MediaError(400, 'INVALID_CURSOR', 'Invalid folder cursor');
      }
    }

    const result = await this.pool.query<Folder & { cursor_at: string }>(
      `SELECT id,group_id,name,cover_photo_id,created_at,
      to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') cursor_at FROM media.folders
      WHERE group_id=$1 AND deleted_at IS NULL AND ($2::timestamptz IS NULL OR (created_at,id)>($2::timestamptz,$3::uuid))
      ORDER BY created_at,id LIMIT $4`,
      [group, at, id, limit + 1],
    );

    const rows = result.rows.slice(0, limit);
    const last = rows.at(-1);
    return {
      items: rows.map(view),
      ...(result.rows.length > limit && last
        ? {
            nextCursor: Buffer.from(
              JSON.stringify({ group, at: last.cursor_at, id: last.id }),
            ).toString('base64url'),
          }
        : {}),
    };
  }

  /** Run one folder change in a transaction and make a repeated request safe. */
  async mutate(
    user: string,
    group: string,
    folder: string | null,
    operation: 'create' | 'rename' | 'delete' | 'cover' | 'move',
    payload: Record<string, unknown>,
    key: string,
    role: 'member' | 'owner',
    context: PolicyContext,
    requestId: string,
  ) {
    await this.enabled(group, context);
    if (role !== 'owner')
      throw new MediaError(403, 'FOLDER_OWNER_REQUIRED', 'Only the group owner can manage folders');

    if (operation === 'create' || operation === 'rename') {
      if (
        typeof payload.name !== 'string' ||
        !payload.name.trim() ||
        payload.name.trim().length > 80
      ) {
        throw new MediaError(400, 'INVALID_FOLDER', 'Folder name must contain 1 to 80 characters');
      }

      payload = { name: payload.name.trim() };
    }

    const requestHash = hash({ group, folder, operation, payload });
    return transaction(this.pool, async client => {
      await lockPolicies(client);
      if (!(await new PolicyStore(this.pool).effective(client, context)).enabled)
        throw new MediaError(403, 'MEDIA_DISABLED', 'Media is unavailable');

      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `folder:${user}:${key}`,
      ]);

      const prior = await client.query(
        'SELECT operation,request_hash,group_id,folder_id FROM media.folder_receipts WHERE actor_id=$1 AND idempotency_key=$2',
        [user, key],
      );

      if (
        prior.rowCount &&
        (prior.rows[0].operation !== operation || prior.rows[0].request_hash !== requestHash)
      ) {
        throw new MediaError(
          409,
          'IDEMPOTENCY_MISMATCH',
          'Key already used for a different folder operation',
        );
      }

      await client.query('INSERT INTO media.albums(group_id) VALUES($1) ON CONFLICT DO NOTHING', [
        group,
      ]);

      await client.query('SELECT group_id FROM media.albums WHERE group_id=$1 FOR UPDATE', [group]);
      let row: Folder | undefined;
      let previousFolderId: string | null = null;

      if (operation === 'move') {
        const photo = String(payload.photoId);
        const target = payload.folderId as string | null;

        const found = await client.query(
          'SELECT id,folder_id,status FROM media.photo_reservations WHERE group_id=$1 AND id=$2 FOR UPDATE',
          [group, photo],
        );

        if (!found.rowCount || !['submitted', 'ready', 'rejected'].includes(found.rows[0].status))
          throw new MediaError(404, 'PHOTO_NOT_FOUND', 'Photo is unavailable');
        previousFolderId = found.rows[0].folder_id;

        if (target) {
          const valid = await client.query(
            'SELECT id FROM media.folders WHERE group_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE',
            [group, target],
          );

          if (!valid.rowCount)
            throw new MediaError(404, 'FOLDER_NOT_FOUND', 'Folder is unavailable');
        }

        if (prior.rowCount) return;

        await client.query(
          'UPDATE media.photo_reservations SET folder_id=$3 WHERE group_id=$1 AND id=$2',
          [group, photo, target],
        );

        if (found.rows[0].folder_id && found.rows[0].folder_id !== target)
          await client.query(
            'UPDATE media.folders SET cover_photo_id=NULL WHERE id=$1 AND cover_photo_id=$2',
            [found.rows[0].folder_id, photo],
          );
      } else {
        if (folder) {
          const found = await client.query<Folder>(
            'SELECT id,group_id,name,cover_photo_id,created_at FROM media.folders WHERE group_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE',
            [group, folder],
          );

          row = found.rows[0];
          if (
            !row &&
            prior.rowCount &&
            operation === 'delete' &&
            prior.rows[0].folder_id === folder
          )
            return;
          if (!row) throw new MediaError(404, 'FOLDER_NOT_FOUND', 'Folder is unavailable');
        }

        if (prior.rowCount) {
          if (operation === 'create') {
            const replay = await client.query<Folder>(
              'SELECT id,group_id,name,cover_photo_id,created_at FROM media.folders WHERE id=$1 AND deleted_at IS NULL',
              [prior.rows[0].folder_id],
            );

            if (!replay.rowCount)
              throw new MediaError(
                409,
                'FOLDER_DELETED',
                'Folder was deleted after the original request',
              );
            return view(replay.rows[0]);
          }

          if (operation === 'delete' && prior.rows[0].folder_id === folder) return;

          if (operation === 'cover') {
            const replay = await client.query<Folder>(
              'SELECT id,group_id,name,cover_photo_id,created_at FROM media.folders WHERE id=$1 AND deleted_at IS NULL',
              [folder],
            );

            return replay.rowCount ? view(replay.rows[0]) : undefined;
          }

          return row ? view(row) : undefined;
        }

        if (operation === 'create') {
          const created = await client.query<Folder>(
            `INSERT INTO media.folders(id,group_id,name) VALUES($1,$2,$3)
            RETURNING id,group_id,name,cover_photo_id,created_at`,
            [randomUUID(), group, payload.name],
          );

          row = created.rows[0];
          folder = row.id;
        } else if (operation === 'rename') {
          const updated = await client.query<Folder>(
            `UPDATE media.folders SET name=$3 WHERE group_id=$1 AND id=$2
            RETURNING id,group_id,name,cover_photo_id,created_at`,
            [group, folder, payload.name],
          );

          row = updated.rows[0];
        } else if (operation === 'delete') {
          await client.query(
            'UPDATE media.photo_reservations SET folder_id=NULL WHERE group_id=$1 AND folder_id=$2',
            [group, folder],
          );

          await client.query(
            'UPDATE media.folders SET cover_photo_id=NULL,deleted_at=now() WHERE id=$1',
            [folder],
          );
        } else {
          const photoId = payload.photoId as string | null;

          if (photoId) {
            const valid = await client.query(
              `SELECT id FROM media.photo_reservations WHERE group_id=$1 AND id=$2 AND folder_id=$3 AND status='ready' FOR UPDATE`,
              [group, photoId, folder],
            );

            if (!valid.rowCount)
              throw new MediaError(
                400,
                'INVALID_FOLDER_COVER',
                'Cover must be a ready photo in this folder',
              );
          }

          const updated = await client.query<Folder>(
            `UPDATE media.folders SET cover_photo_id=$3 WHERE id=$1 AND group_id=$2
            RETURNING id,group_id,name,cover_photo_id,created_at`,
            [folder, group, photoId],
          );

          row = updated.rows[0];
        }
      }

      const folderId = folder;

      await client.query(
        'INSERT INTO media.folder_receipts(actor_id,idempotency_key,operation,request_hash,group_id,folder_id) VALUES($1,$2,$3,$4,$5,$6)',
        [user, key, operation, requestHash, group, folderId],
      );

      const event = {
        id: randomUUID(),
        type: 'media.folder.changed',
        version: 1,
        source: 'media',
        occurredAt: new Date().toISOString(),
        subject: group,
        requestId,
        data: {
          groupId: group,
          folderId,
          action: operation,
          ...(payload.photoId ? { photoId: payload.photoId } : {}),
          ...(operation === 'move' ? { previousFolderId } : {}),
        },
      };

      await client.query('INSERT INTO media.outbox(id,event) VALUES($1,$2)', [event.id, event]);
      return row ? view(row) : undefined;
    });
  }
}
