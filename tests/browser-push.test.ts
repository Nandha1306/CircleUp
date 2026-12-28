import { createECDH, createPublicKey, randomUUID, verify } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { isPushEndpoint, PushIdentity, pushIdentity, sendBrowserPushes } from '../services/notifications/src/browser-push.js';
import { closePool, getPool } from '../services/notifications/src/db.js';
import { sendPhonePushes, type PhonePush } from '../services/notifications/src/phone-push.js';

const pair = createECDH('prime256v1');
pair.generateKeys();
const privateKey = Buffer.from(pair.getPrivateKey('hex').padStart(64, '0'), 'hex').toString('base64url');
const identity = new PushIdentity(privateKey, 'mailto:admin@example.test');
const chrome = 'https://fcm.googleapis.com/fcm/send/';

describe('browser push', () => {
  it('signs a token that a push service can check with the public key alone', () => {
    const [, token, key] = /^vapid t=(.+), k=(.+)$/.exec(identity.authorization(chrome + 'a'))!;
    const [head, claims, signature] = token.split('.');
    const point = Buffer.from(key, 'base64url');
    const publicKey = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256',
      x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } });

    expect(verify('sha256', Buffer.from(head + '.' + claims), { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url'))).toBe(true);
    const body = JSON.parse(Buffer.from(claims, 'base64url').toString());
    expect(body).toMatchObject({ aud: 'https://fcm.googleapis.com', sub: 'mailto:admin@example.test' });
    expect(body.exp).toBeLessThanOrEqual(Date.now() / 1000 + 3601);
  });

  it('only accepts addresses of real push services', () => {
    for (const good of [chrome + 'a', 'https://updates.push.services.mozilla.com/wpush/v2/a',
      'https://wns2-par02p.notify.windows.com/w/?token=a', 'https://web.push.apple.com/a']) {
      expect(isPushEndpoint(good), good).toBe(true);
    }
    for (const bad of ['http://fcm.googleapis.com/a', 'https://localhost/a', 'https://169.254.169.254/latest',
      'https://fcm.googleapis.com.evil.example/a', 'https://evilpush.apple.com/a', 'https://a@fcm.googleapis.com/a',
      'https://fcm.googleapis.com:8443/a', 'nonsense']) {
      expect(isPushEndpoint(bad), bad).toBe(false);
    }
  });

  it('stays off without a key and refuses a broken setup', () => {
    expect(pushIdentity({})).toBeUndefined();
    expect(() => pushIdentity({ WEB_PUSH_PRIVATE_KEY: 'short', WEB_PUSH_SUBJECT: 'mailto:a@example.test' })).toThrow('32 bytes');
    expect(() => pushIdentity({ WEB_PUSH_PRIVATE_KEY: privateKey })).toThrow('SUBJECT');
  });
});

describe.skipIf(!process.env.CU059_TEST_URL)('browser push on PostgreSQL', () => {
  const schema = 'push_' + randomUUID().replaceAll('-', '');
  const send = vi.fn<typeof fetch>();

  beforeAll(async () => {
    const url = new URL(process.env.CU059_TEST_URL!);
    url.searchParams.set('options', '-c search_path=' + schema);
    vi.stubEnv('DATABASE_URL', url.href);
    await getPool().query('CREATE SCHEMA ' + schema);
    const directory = 'services/notifications/migrations/';
    for (const file of readdirSync(directory).filter(file => file.endsWith('.sql')).sort()) {
      // A row from before the upgrade must stay quiet.
      if (file.startsWith('007')) await note(randomUUID());
      await getPool().query(readFileSync(directory + file, 'utf8'));
    }
  });

  afterAll(async () => {
    await getPool().query('DROP SCHEMA ' + schema + ' CASCADE');
    await closePool();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    send.mockReset();
    send.mockImplementation(async () => new Response(null, { status: 201 }));
  });

  /** Put one row in somebody's inbox. */
  async function note(user: string, group: string | null = null) {
    await getPool().query("INSERT INTO notifications(user_id,kind,title,group_id) VALUES ($1,'test','Private title',$2)",
      [user, group]);
  }

  /** Register one browser. */
  async function browser(user: string, endpoint = chrome + randomUUID()) {
    await getPool().query(
      "INSERT INTO notification_devices(device_id,user_id,platform,endpoint,p256dh,auth) VALUES ($1,$2,'web',$3,'k','a')",
      [randomUUID(), user, endpoint]);
    return endpoint;
  }

  it('tells each of the member\'s browsers once, without any content', async () => {
    const [ana, ben] = [randomUUID(), randomUUID()];
    const endpoints = [await browser(ana), await browser(ana)].sort();
    await browser(ben);
    await note(ana);
    await note(ana);

    expect(await sendBrowserPushes(identity, send)).toBe(2);
    expect(send.mock.calls.map(call => call[0]).sort()).toEqual(endpoints);
    expect(send.mock.calls[0][1]).toMatchObject({ method: 'POST', redirect: 'error' });
    expect(send.mock.calls[0][1]!.body).toBeUndefined();
    expect(JSON.stringify(send.mock.calls)).not.toContain('Private title');
    expect(await sendBrowserPushes(identity, send)).toBe(0);
  });

  it('respects push off, a muted circle and a row that was already read', async () => {
    const [off, muted, read, group] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    for (const user of [off, muted, read]) await browser(user);
    await getPool().query(
      `INSERT INTO notification_preferences(user_id,push_enabled,muted_group_ids)
       VALUES ($1,false,'{}'),($2,true,ARRAY[$3]::uuid[])`, [off, muted, group]);
    await note(off);
    await note(muted, group);
    await note(read);
    await getPool().query('UPDATE notifications SET is_read=true WHERE user_id=$1', [read]);

    expect(await sendBrowserPushes(identity, send)).toBe(0);
    expect(send).not.toHaveBeenCalled();
    await note(muted);
    expect(await sendBrowserPushes(identity, send)).toBe(1);
  });

  it('forgets a browser that is gone or has a forbidden address, and keeps one that failed', async () => {
    const ana = randomUUID();
    const [gone, failing, offline] = [await browser(ana), await browser(ana), await browser(ana)];
    await browser(ana, 'https://localhost/admin');
    send.mockImplementation(async url => {
      if (url === offline) throw Error('offline');
      return new Response(null, { status: url === gone ? 410 : 500 });
    });
    await note(ana);

    expect(await sendBrowserPushes(identity, send)).toBe(0);
    expect(send).toHaveBeenCalledTimes(3);
    const { rows } = await getPool().query('SELECT endpoint FROM notification_devices WHERE user_id=$1', [ana]);
    expect(rows.map(row => row.endpoint).sort()).toEqual([failing, offline].sort());
  });

  it('sends a phone notice once and leaves the browser claim alone', async () => {
    await getPool().query('UPDATE notifications SET phone_push_due=false');
    const ana = randomUUID();
    await getPool().query(
      "INSERT INTO notification_devices(device_id,user_id,platform,token) VALUES ($1,$2,'android',$3)",
      [randomUUID(), ana, randomUUID()]);
    await note(ana);
    const sender = { notify: async () => 'sent' } as unknown as PhonePush;

    expect(await sendPhonePushes(sender)).toBe(1);
    expect(await sendPhonePushes(sender)).toBe(0);
    const { rows } = await getPool().query('SELECT push_due FROM notifications WHERE user_id=$1', [ana]);
    expect(rows).toEqual([{ push_due: true }]);
  });
});
