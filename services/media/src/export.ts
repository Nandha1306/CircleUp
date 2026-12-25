import type { Pool } from 'pg';

/** Metadata for one non-deleted photo uploaded by the member. */
export interface ExportedPhoto {
  id: string;
  circleId: string;
  bytes: number;
  contentType: string;
  caption: string | null;
  status: string;
  createdAt: string;
}

/** Everything Media exports about one signed-in member (metadata only, no files). */
export interface MediaExport {
  photos: ExportedPhoto[];
}

/** Read metadata for photos uploaded by this member, skipping deleted photos. */
export async function memberExport(db: Pool, userId: string): Promise<MediaExport> {
  // deletions.ts marks deleted photos with status = 'deleted' and sets deleted_at.
  const result = await db.query<{
    id: string;
    circleId: string;
    bytes: string;
    contentType: string;
    caption: string | null;
    status: string;
    createdAt: Date;
  }>(
    `SELECT
      id,
      group_id AS "circleId",
      bytes,
      content_type AS "contentType",
      caption,
      status,
      created_at AS "createdAt"
    FROM media.photo_reservations
    WHERE uploader_id = $1
      AND status <> 'deleted'
      AND deleted_at IS NULL
    ORDER BY created_at DESC, id DESC`,
    [userId],
  );

  return {
    photos: result.rows.map(row => ({
      id: row.id,
      circleId: row.circleId,
      bytes: Number(row.bytes),
      contentType: row.contentType,
      caption: row.caption,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}
