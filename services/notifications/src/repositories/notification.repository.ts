import { getPool } from '../db.js';
import type { Prefs } from './writes.js';

/** One notification as the API returns it. */
export interface Notification {
  id: string;
  kind: string;
  title: string;
  createdAt: string;
  read: boolean;
  groupId?: string;
  pollId?: string;
}

/** One page of notifications. */
export interface NotificationPage {
  items: Notification[];
  nextCursor?: string;
}

/** Position of the last item already shown. */
export interface NotificationCursor {
  createdAt: string;
  id: string;
}

/** Count unread inbox rows for this account, including pages the client has not fetched. */
export async function unreadCount(userId: string): Promise<number> {
  const { rows } = await getPool().query<{ count: number }>(
    'SELECT count(*)::int AS count FROM notifications WHERE user_id=$1 AND NOT is_read',
    [userId],
  );

  return rows[0].count;
}

/** One row as the database returns it. */
interface NotificationRow {
  id: string;
  kind: string;
  title: string;
  created_at: string;
  is_read: boolean;
  group_id: string | null;
  poll_id: string | null;
}

/** Read the user's settings, or the ones the senders apply to a user who never saved any. */
export async function readPrefs(userId: string): Promise<Prefs> {
  const result = await getPool().query<Prefs>(
    `
    SELECT
      email_enabled AS email,
      push_enabled AS push,
      muted_group_ids AS "mutedGroupIds"
    FROM notification_preferences
    WHERE user_id = $1
    `,
    [userId]
  );

  // Without a row, delivery.ts sends no email and browser-push.ts does send notices.
  // Keep these in step with the COALESCE defaults in those two files.
  return result.rows[0] ?? { email: false, push: true, mutedGroupIds: [] };
}

/** Return a user's notifications, newest first, one page at a time. */
export async function listNotifications(
  userId: string,
  limit = 25,
  cursor?: NotificationCursor
): Promise<NotificationPage> {
  const result = await getPool().query<NotificationRow>(
    `
    SELECT
      id,
      kind,
      title,
      to_char(
        created_at AT TIME ZONE 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
      ) AS created_at,
      is_read,
      group_id
      ,poll_id
    FROM notifications
    WHERE user_id = $1
      AND (
        $2::timestamptz IS NULL
        OR (created_at, id) <
           ($2::timestamptz, $3::uuid)
      )
    ORDER BY created_at DESC, id DESC
    LIMIT $4
    `,
    [
      userId,
      cursor?.createdAt ?? null,
      cursor?.id ?? null,
      limit + 1,
    ]
  );

  const hasMore = result.rows.length > limit;
  const rows = result.rows.slice(0, limit);

  const items: Notification[] = rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    title: row.title,
    createdAt: row.created_at,
    read: row.is_read,
    ...(row.group_id !== null
      ? { groupId: row.group_id }
      : {}),
    ...(row.group_id !== null && row.poll_id !== null
      ? { pollId: row.poll_id }
      : {}),
  }));

  const lastRow = rows[rows.length - 1];

  if (hasMore && lastRow) {
    const nextCursor = Buffer.from(
      JSON.stringify({
        createdAt: lastRow.created_at,
        id: lastRow.id,
      })
    ).toString('base64url');

    return { items, nextCursor };
  }

  return { items };
}
