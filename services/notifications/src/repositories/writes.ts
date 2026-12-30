import type { Pool } from 'pg';
import { getPool } from '../db.js';

/** A user's notification settings. */
export type Prefs = { email: boolean; push: boolean; mutedGroupIds: string[] };

/** A device that can receive push notifications: browser or phone. */
export type Device =
   { platform: 'web'; webPush: { endpoint: string; p256dh: string; auth: string } }
  | { platform: 'android' | 'ios'; token: string };

/** Mark one of the user's own notifications as read. */
export function markRead(user: string, id: string) {
  return getPool().query(
    'UPDATE notifications SET is_read=true WHERE user_id=$1 AND id=$2',
    [user, id]
  );
}

/** Insert or replace the user's settings. */
export function savePrefs(user: string, body: Prefs) {
  return getPool().query(
    `
    INSERT INTO notification_preferences(user_id,email_enabled,push_enabled,muted_group_ids)
    VALUES ($1,$2,$3,$4) ON CONFLICT (user_id) DO UPDATE SET
      email_enabled=excluded.email_enabled, push_enabled=excluded.push_enabled,
      muted_group_ids=excluded.muted_group_ids, updated_at=now()
    RETURNING email_enabled AS email,push_enabled AS push,muted_group_ids AS "mutedGroupIds"`,
    [user, body.email, body.push, body.mutedGroupIds]
  );
}

/** Delete only the signed-in member's own device. Safe to repeat after logout retries. */
export function removeDevice(user: string, id: string) {
  return getPool().query('DELETE FROM notification_devices WHERE user_id=$1 AND device_id=$2', [user, id]);
}

/**
 * Insert or update a device; another user's device id cannot be taken over.
 * A phone token names one installed app. If a member closed the app without signing out, the next
 * member on that phone takes the token over, so the first member's notices stop arriving there.
 */
export async function saveDevice(user: string, id: string, body: Device) {
  // Clear obsolete credentials on platform changes and prevent device takeover.
  const credentials =
    body.platform === 'web'
      ? [null, body.webPush.endpoint, body.webPush.p256dh, body.webPush.auth]
      : [body.token, null, null, null];

  const save = (db: Pick<Pool, 'query'>) => db.query(
    `
    INSERT INTO notification_devices(device_id,user_id,platform,token,endpoint,p256dh,auth)
    VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (device_id) DO UPDATE SET
      platform=excluded.platform, token=excluded.token, endpoint=excluded.endpoint,
      p256dh=excluded.p256dh, auth=excluded.auth, updated_at=now()
    WHERE notification_devices.user_id=excluded.user_id`,
    [id, user, body.platform, ...credentials],
  );
  if (body.platform === 'web') return save(getPool());

  const db = await getPool().connect();
  try {
    await db.query('BEGIN');
    await db.query(
      'DELETE FROM notification_devices WHERE platform=$1 AND token=$2 AND device_id<>$3',
      [body.platform, body.token, id],
    );
    const saved = await save(db);

    // A refused device id must not remove anybody's registration.
    await db.query(saved.rowCount ? 'COMMIT' : 'ROLLBACK');
    return saved;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}
