import { createECDH, createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { getPool } from './db.js';

// The server posts to an address that a browser gave us, so only known push services are allowed.
const pushHosts = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)+notify\.windows\.com|([a-z0-9-]+\.)*push\.apple\.com)$/;

/** Is this the address of a real browser push service? */
export function isPushEndpoint(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);

  return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash &&
    pushHosts.test(url.hostname);
}

/** Proves to push services that a notice comes from this app (the VAPID standard, RFC 8292). */
export class PushIdentity {
  readonly publicKey: string;
  private readonly key: KeyObject;

  /** The private key is 32 bytes in base64url; the subject is a contact address for push services. */
  constructor(privateKey: string, private readonly subject: string) {
    const secret = Buffer.from(privateKey, 'base64url');
    if (secret.length !== 32) throw Error('WEB_PUSH_PRIVATE_KEY must be 32 bytes in base64url');
    if (!/^(mailto:|https:\/\/)\S+$/.test(subject)) {
      throw Error('WEB_PUSH_SUBJECT must be a mailto: or https: address');
    }

    const pair = createECDH('prime256v1');
    pair.setPrivateKey(secret);
    const point = pair.getPublicKey();
    this.publicKey = point.toString('base64url');
    this.key = createPrivateKey({
      format: 'jwk',
      key: {
        kty: 'EC',
        crv: 'P-256',
        d: privateKey,
        x: point.subarray(1, 33).toString('base64url'),
        y: point.subarray(33).toString('base64url'),
      },
    });
  }

  /** Build the Authorization header for one push service, valid for an hour. */
  authorization(endpoint: string): string {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const text = encode({ typ: 'JWT', alg: 'ES256' }) + '.' + encode({
      aud: new URL(endpoint).origin,
      exp: Math.floor(Date.now() / 1000) + 3600,
      sub: this.subject,
    });
    const signature = sign('sha256', Buffer.from(text), { key: this.key, dsaEncoding: 'ieee-p1363' });

    return `vapid t=${text}.${signature.toString('base64url')}, k=${this.publicKey}`;
  }
}

/** Read the push settings; without a key, browser push stays off. */
export function pushIdentity(env: NodeJS.ProcessEnv = process.env): PushIdentity | undefined {
  return env.WEB_PUSH_PRIVATE_KEY
    ? new PushIdentity(env.WEB_PUSH_PRIVATE_KEY, env.WEB_PUSH_SUBJECT ?? '')
    : undefined;
}

/**
 * Send one notice for new unread inbox rows to each of the member's browsers.
 * Rows are claimed before sending: a lost notice is fine because the inbox still has the row.
 */
export async function sendBrowserPushes(
  identity: PushIdentity,
  send: typeof fetch = fetch,
): Promise<number> {
  const { rows } = await getPool().query<{ id: string; endpoint: string }>(
    `WITH due AS (
       SELECT id FROM notifications WHERE push_due ORDER BY created_at LIMIT 200 FOR UPDATE SKIP LOCKED
     ), claimed AS (
       UPDATE notifications n SET push_due=false FROM due WHERE n.id=due.id
       RETURNING n.user_id,n.group_id,n.is_read,n.created_at
     ), people AS (
       SELECT DISTINCT c.user_id FROM claimed c LEFT JOIN notification_preferences p ON p.user_id=c.user_id
       WHERE NOT c.is_read AND c.created_at>now()-interval '10 minutes'
         AND COALESCE(p.push_enabled,true) AND NOT COALESCE(c.group_id=ANY(p.muted_group_ids),false)
     )
     SELECT id,endpoint FROM (
       SELECT d.device_id AS id,d.endpoint,
              row_number() OVER (PARTITION BY d.user_id ORDER BY d.updated_at DESC) AS place
       FROM notification_devices d JOIN people USING (user_id) WHERE d.platform='web'
     ) newest WHERE place<=10`,
  );

  const sent = await Promise.all(rows.map(async device => {
    let gone = !isPushEndpoint(device.endpoint);

    if (!gone) {
      try {
        const response = await send(device.endpoint, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
          // No body: the notice says only that something is new.
          headers: {
            Authorization: identity.authorization(device.endpoint),
            TTL: '3600',
            Topic: 'circleup-inbox',
          },
        });
        if (response.ok) return true;
        gone = response.status === 404 || response.status === 410;
      } catch {
        return false;
      }
    }

    // The browser unsubscribed; a newer subscription on the same row stays.
    if (gone) {
      await getPool().query('DELETE FROM notification_devices WHERE device_id=$1 AND endpoint=$2', [
        device.id,
        device.endpoint,
      ]);
    }

    return false;
  }));

  return sent.filter(Boolean).length;
}
