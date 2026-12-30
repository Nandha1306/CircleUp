import type { Pool } from 'pg';
import type { PrivateObjects } from './objects.js';
import { imageType } from './objects.js';
import { MediaError } from './errors.js';
import { PolicyStore, uuidPattern, type PolicyContext } from './policies.js';

interface PhotoRow {
  id: string;
  group_id: string;
  uploader_id: string;
  folder_id?: string | null;
  status: 'reserved' | 'submitted' | 'ready' | 'rejected' | 'expired' | 'deleted';
  caption: string | null;
  created_at: Date;
  cursor_at: string;
  approved_key: string | null;
  thumbnail_key: string | null;
}

/**
 * Return only the public photo fields. Links appear once the photo is approved.
 * `mine` tells the reader whether they uploaded it, without naming the uploader of other photos.
 */
function view(row: PhotoRow, user?: string) {
  const path = `/v1/groups/${row.group_id}/photos/${row.id}/content`;
  return {
    id: row.id,
    status: row.status,
    ...(user ? { mine: row.uploader_id === user } : {}),
    ...(row.folder_id !== undefined ? { folderId: row.folder_id } : {}),
    ...(row.caption ? { caption: row.caption } : {}),
    ...(row.status === 'ready'
      ? { thumbnailUrl: path + '?variant=thumbnail', downloadUrl: path + '?variant=download' }
      : {}),
  };
}

/** Reads photos for members who are allowed to see them. */
export class AlbumStore {
  constructor(
    private pool: Pool,
    private objects: PrivateObjects,
  ) {}

  /** Refuse album reads when media is turned off for this circle. */
  private async enabled(context: PolicyContext) {
    const client = await this.pool.connect();

    try {
      if (!(await new PolicyStore(this.pool).effective(client, context)).enabled)
        throw new MediaError(403, 'MEDIA_DISABLED', 'Media is unavailable');
    } finally {
      client.release();
    }
  }

  /** List one page of photos, optionally from one folder. */
  async list(
    group: string,
    context: PolicyContext,
    limit = 25,
    cursor?: string,
    folderFilter?: string,
    user?: string,
  ) {
    await this.enabled(context);

    let at: string | null = null,
      id: string | null = null;

    if (cursor) {
      try {
        if (cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error();
        const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
        if (
          !uuidPattern.test(value.id ?? '') ||
          typeof value.at !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(value.at) ||
          !Number.isFinite(Date.parse(value.at)) ||
          new Date(value.at).toISOString().slice(0, 19) !== value.at.slice(0, 19)
        )
          throw new Error();
        if (
          value.group !== undefined &&
          (value.group !== group || value.filter !== (folderFilter ?? 'all'))
        )
          throw new Error();
        if (folderFilter && value.group === undefined) throw new Error();
        at = value.at;
        id = value.id;
      } catch {
        throw new MediaError(400, 'INVALID_CURSOR', 'Invalid album cursor');
      }
    }

    const result = await this.pool.query<PhotoRow>(
      `SELECT id,group_id,uploader_id,status,caption,folder_id,created_at,
      to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at FROM media.photo_reservations
      WHERE group_id=$1 AND status IN ('submitted','ready','rejected')
      AND ($5::text IS NULL OR ($5='unfiled' AND folder_id IS NULL) OR folder_id::text=$5)
      AND ($2::timestamptz IS NULL OR (created_at,id)<($2::timestamptz,$3::uuid))
      ORDER BY created_at DESC,id DESC LIMIT $4`,
      [group, at, id, limit + 1, folderFilter ?? null],
    );

    const rows = result.rows.slice(0, limit);
    const last = rows.at(-1);
    return {
      items: rows.map(row => view(row, user)),
      ...(result.rows.length > limit && last
        ? {
            nextCursor: Buffer.from(
              JSON.stringify({
                at: last.cursor_at,
                id: last.id,
                group,
                filter: folderFilter ?? 'all',
              }),
            ).toString('base64url'),
          }
        : {}),
    };
  }

  /** Find one photo and hide it when it is deleted, expired or someone else's draft. */
  async photo(user: string, group: string, id: string, context: PolicyContext) {
    await this.enabled(context);

    const result = await this.pool.query<PhotoRow>(
      'SELECT * FROM media.photo_reservations WHERE group_id=$1 AND id=$2',
      [group, id],
    );

    const row = result.rows[0];
    if (
      !row ||
      row.status === 'deleted' ||
      row.status === 'expired' ||
      (row.status === 'reserved' && row.uploader_id !== user)
    )
      throw new MediaError(404, 'PHOTO_NOT_FOUND', 'Photo is unavailable');
    return row;
  }

  async metadata(user: string, group: string, id: string, context: PolicyContext) {
    return view(await this.photo(user, group, id, context), user);
  }

  /** Read one processed image from private storage. */
  private async approved(row: PhotoRow, variant: 'thumbnail' | 'download') {
    const key = variant === 'thumbnail' ? row.thumbnail_key : row.approved_key;
    // Never serve a raw original, even if a database key is misconfigured.
    if (
      key !==
      `private/groups/${row.group_id}/photos/${row.id}/${variant === 'thumbnail' ? 'thumbnail' : 'approved'}`
    )
      throw new MediaError(503, 'CONTENT_UNAVAILABLE', 'Approved image is unavailable');
    const bytes = await this.objects.read(key);
    if (!bytes || imageType(bytes) !== 'image/webp')
      throw new MediaError(503, 'CONTENT_UNAVAILABLE', 'Approved image is unavailable');

    return bytes;
  }

  /** Read the processed image of a reported photo by its id alone. The route checks the admin. */
  async reported(id: string) {
    /** Find the photo only while its processed image may be shown. */
    const ready = async () => {
      const { rows } = await this.pool.query<PhotoRow>(
        "SELECT * FROM media.photo_reservations WHERE id=$1 AND status='ready'",
        [id],
      );

      if (!rows[0]) throw new MediaError(404, 'PHOTO_NOT_FOUND', 'Photo is unavailable');

      return rows[0];
    };

    const bytes = await this.approved(await ready(), 'download');
    // The photo may have been deleted during the read.
    await ready();

    return bytes;
  }

  /** Read the approved thumbnail or download, never the raw original. */
  async content(
    user: string,
    group: string,
    id: string,
    variant: 'thumbnail' | 'download',
    context: PolicyContext,
  ) {
    const row = await this.photo(user, group, id, context);
    if (row.status !== 'ready')
      throw new MediaError(404, 'PHOTO_NOT_READY', 'Approved image is unavailable');
    const bytes = await this.approved(row, variant);
    // Deletion can commit while the object provider is reading. Recheck the tombstone.
    const current = await this.photo(user, group, id, context);
    if (current.status !== 'ready')
      throw new MediaError(404, 'PHOTO_NOT_READY', 'Approved image is unavailable');
    return bytes;
  }
}
