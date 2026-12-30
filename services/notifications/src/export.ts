import type { Pool } from 'pg';

/** One notification stored for the member. */
export interface ExportedNotification {
  kind: string;
  title: string;
  circleId: string | null;
  isRead: boolean;
  createdAt: string;
}

/** The member's notification preferences, matching the existing API shape. */
export interface ExportedPreferences {
  email: boolean;
  push: boolean;
  mutedGroupIds: string[];
}

/** One registered device belonging to the member, without push tokens or keys. */
export interface ExportedDevice {
  platform: string;
  updatedAt: string;
}

/** Stored locks involving this member; another guardian's identity is never included. */
export interface ExportedParentNotificationLock {
  childId: string;
  createdAt: string;
}

/** Everything Notifications stores about one signed-in member for download. */
export interface NotificationsExport {
  notifications: ExportedNotification[];
  preferences: ExportedPreferences | null;
  devices: ExportedDevice[];
  parentNotificationLocks: ExportedParentNotificationLock[];
}

/** Read one member's notifications, preferences and device platforms without push credentials. */
export async function memberExport(db: Pool, userId: string): Promise<NotificationsExport> {
  const notificationsResult = await db.query<{
    kind: string;
    title: string;
    circleId: string | null;
    isRead: boolean;
    createdAt: Date;
  }>(
    `SELECT
      kind,
      title,
      group_id AS "circleId",
      is_read AS "isRead",
      created_at AS "createdAt"
    FROM notifications
    WHERE user_id = $1
    ORDER BY created_at DESC, id DESC`,
    [userId],
  );

  const preferencesResult = await db.query<ExportedPreferences>(
    `SELECT
      email_enabled AS email,
      push_enabled AS push,
      muted_group_ids AS "mutedGroupIds"
    FROM notification_preferences
    WHERE user_id = $1`,
    [userId],
  );

  const devicesResult = await db.query<{
    platform: string;
    updatedAt: Date;
  }>(
    `SELECT
      platform,
      updated_at AS "updatedAt"
    FROM notification_devices
    WHERE user_id = $1
    ORDER BY updated_at DESC, device_id DESC`,
    [userId],
  );
  const locksResult = await db.query<{ childId: string; createdAt: Date }>(
    `SELECT child_id AS "childId",created_at AS "createdAt"
     FROM notification_parent_locks WHERE child_id=$1 OR guardian_id=$1
     ORDER BY created_at,child_id`,
    [userId],
  );

  return {
    notifications: notificationsResult.rows.map(row => ({
      kind: row.kind,
      title: row.title,
      circleId: row.circleId,
      isRead: row.isRead,
      createdAt: row.createdAt.toISOString(),
    })),
    preferences: preferencesResult.rows[0] ?? null,
    devices: devicesResult.rows.map(row => ({
      platform: row.platform,
      updatedAt: row.updatedAt.toISOString(),
    })),
    parentNotificationLocks: locksResult.rows.map(row => ({
      childId: row.childId,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}
