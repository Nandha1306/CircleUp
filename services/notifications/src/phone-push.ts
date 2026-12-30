import { readFileSync } from 'node:fs';
import { importPKCS8, SignJWT } from 'jose';
import { getPool } from './db.js';

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

/** Firebase HTTP v1 sender. Credentials stay in a server-only secret file. */
export class PhonePush {
  private access?: { token: string; expiresAt: number };

  constructor(private account: ServiceAccount, private send: typeof fetch = fetch) {
    if (!/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(account.project_id) ||
      !account.client_email.endsWith('.iam.gserviceaccount.com') ||
      !account.private_key.includes('BEGIN PRIVATE KEY')) {
      throw new Error('Invalid Firebase service account configuration');
    }
  }

  private async token() {
    if (this.access && this.access.expiresAt > Date.now() + 60_000) return this.access.token;
    const key = await importPKCS8(this.account.private_key, 'RS256');
    const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/firebase.messaging' })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(this.account.client_email)
      .setAudience('https://oauth2.googleapis.com/token')
      .setIssuedAt().setExpirationTime('1h').sign(key);
    const response = await this.send('https://oauth2.googleapis.com/token', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
    });
    if (!response.ok) throw new Error('Firebase authorization unavailable');
    const result = await response.json() as { access_token?: string; expires_in?: number };
    if (!result.access_token || !Number.isFinite(result.expires_in) || result.expires_in! <= 0) {
      throw new Error('Firebase authorization unavailable');
    }
    this.access = { token: result.access_token, expiresAt: Date.now() + result.expires_in! * 1000 };
    return this.access.token;
  }

  /** Never send account names, group IDs, location, invitation tokens or inbox text. */
  async notify(deviceToken: string): Promise<'sent' | 'gone' | 'rejected' | 'retry'> {
    const response = await this.send(
      `https://fcm.googleapis.com/v1/projects/${this.account.project_id}/messages:send`,
      {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { Authorization: 'Bearer ' + await this.token(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: {
          token: deviceToken,
          notification: { title: 'CircleUp', body: 'Open CircleUp to check your inbox.' },
          data: { kind: 'inbox' },
          android: { priority: 'normal', notification: { channel_id: 'circleup-inbox', tag: 'circleup-inbox' } },
          apns: { headers: { 'apns-collapse-id': 'circleup-inbox' }, payload: { aps: { sound: 'default' } } },
        } }),
      },
    );
    if (response.ok) return 'sent';
    // INVALID_ARGUMENT can mean a server payload error, so only UNREGISTERED
    // is strong enough evidence to delete a device token.
    const body = await response.json().catch(() => undefined) as {
      error?: { details?: { errorCode?: string }[] };
    } | undefined;
    return phonePushFailure(response.status, body?.error?.details ?? []);
  }

  /** A generic call alert expires with the ringing window; identifiers stay off the lock screen. */
  async notifyCall(deviceToken: string, expiresAt: number): Promise<'sent' | 'gone' | 'rejected' | 'retry' | 'expired'> {
    const token = await this.token();
    const seconds = Math.min(60, Math.floor((expiresAt - Date.now()) / 1000));
    if (seconds < 5) return 'expired';
    const response = await this.send(`https://fcm.googleapis.com/v1/projects/${this.account.project_id}/messages:send`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(Math.min(5000, seconds * 1000)),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: {
        token: deviceToken,
        notification: { title: 'CircleUp', body: 'Incoming call. Open CircleUp to respond.' },
        // An open app names its notices by data.tag, a closed one by the Android tag.
        data: { kind: 'call', expiresAt: String(expiresAt), tag: 'circleup-call' },
        android: { priority: 'high', ttl: seconds + 's', notification: {
          channel_id: 'circleup-ringing', tag: 'circleup-call', sound: 'call_ring', visibility: 'PRIVATE',
        } },
      } }),
    });
    if (response.ok) return 'sent';
    const body = await response.json().catch(() => undefined) as { error?: { details?: { errorCode?: string }[] } } | undefined;
    return phonePushFailure(response.status, body?.error?.details ?? []);
  }

  /** Takes the place of the ringing notice, because it uses the same tag. It names nobody. */
  async notifyMissedCall(deviceToken: string): Promise<'sent' | 'gone' | 'rejected' | 'retry'> {
    const token = await this.token();
    const response = await this.send(`https://fcm.googleapis.com/v1/projects/${this.account.project_id}/messages:send`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: {
        token: deviceToken,
        notification: { title: 'Missed call', body: 'Open CircleUp to see your circle.' },
        data: { kind: 'call-missed', tag: 'circleup-call' },
        // High priority, because the phone may still be ringing for a call that is over.
        android: { priority: 'high', ttl: '86400s', notification: {
          channel_id: 'circleup-inbox', tag: 'circleup-call', visibility: 'PRIVATE',
        } },
      } }),
    });
    if (response.ok) return 'sent';
    const body = await response.json().catch(() => undefined) as { error?: { details?: { errorCode?: string }[] } } | undefined;
    return phonePushFailure(response.status, body?.error?.details ?? []);
  }
}

/** Delete only proven expired registrations; reject bad devices without retrying the batch. */
export function phonePushFailure(status: number, details: { errorCode?: string }[]) {
  if (status === 401 || status === 429 || status >= 500) return 'retry' as const;
  if (status === 404 && details.some(item => item.errorCode === 'UNREGISTERED')) return 'gone' as const;
  if (details.some(item => ['INVALID_ARGUMENT', 'SENDER_ID_MISMATCH'].includes(item.errorCode ?? ''))) {
    return 'rejected' as const;
  }
  // Authentication, rate limits and provider outages are service failures, not dead devices.
  return 'retry' as const;
}

/** Two independent configuration gates; missing credentials never enable sending. */
export function phonePush(env: NodeJS.ProcessEnv = process.env) {
  if (env.PHONE_PUSH_ENABLED !== '1' || !env.FIREBASE_SERVICE_ACCOUNT_FILE) return undefined;
  return new PhonePush(JSON.parse(readFileSync(env.FIREBASE_SERVICE_ACCOUNT_FILE, 'utf8')));
}

/** Phone and browser workers have independent claim flags. Never claim browser work. */
export async function sendPhonePushes(sender: Pick<PhonePush, 'notify'>): Promise<number> {
  const db = await getPool().connect();
  try {
    await db.query('BEGIN');
    const due = await db.query<{ id: string }>(
      `SELECT id FROM notifications WHERE phone_push_due ORDER BY created_at,id
       LIMIT 20 FOR UPDATE SKIP LOCKED`,
    );
    if (!due.rows.length) { await db.query('COMMIT'); return 0; }
    const ids = due.rows.map(row => row.id);
    const devices = await db.query<{ id: string; token: string }>(
      `SELECT DISTINCT d.device_id AS id,d.token FROM notification_devices d
       JOIN notifications n ON n.user_id=d.user_id
       LEFT JOIN notification_preferences p ON p.user_id=n.user_id
       WHERE n.id=ANY($1::uuid[]) AND NOT n.is_read
         AND n.created_at>now()-interval '10 minutes'
         AND COALESCE(p.push_enabled,true)
         AND NOT COALESCE(n.group_id=ANY(p.muted_group_ids),false)
         AND d.platform='android'`, [ids],
    );
    let sent = 0;
    let rejected = 0;
    for (const device of devices.rows) {
      const outcome = await sender.notify(device.token);
      if (outcome === 'retry') throw new Error('Phone push temporarily unavailable');
      if (outcome === 'sent') sent++;
      else if (outcome === 'rejected') rejected++;
      else if (outcome === 'gone') await db.query('DELETE FROM notification_devices WHERE device_id=$1 AND token=$2',
        [device.id, device.token]);
    }
    await db.query('UPDATE notifications SET phone_push_due=false WHERE id=ANY($1::uuid[])', [ids]);
    await db.query('COMMIT');
    if (rejected) console.warn('Rejected phone push devices:', rejected);
    return sent;
  } catch {
    await db.query('ROLLBACK');
    throw new Error('Phone push temporarily unavailable');
  } finally { db.release(); }
}
