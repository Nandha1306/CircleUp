import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPool, closePool } from '../services/notifications/src/db.js';
import { sendPhonePushes } from '../services/notifications/src/phone-push.js';

const url = process.env.PHONE_PUSH_TEST_URL;
const schema = 'push_' + randomUUID().replaceAll('-', '');
describe.skipIf(!url)('phone push batches on disposable PostgreSQL', () => {
  beforeAll(async () => {
    if (!/^\/pavi_phone_push_test_[a-z0-9_]+$/.test(new URL(url!).pathname)) throw Error('Disposable phone-push database required');
    const isolated = new URL(url!);
    isolated.searchParams.set('options', '-c search_path=' + schema);
    vi.stubEnv('DATABASE_URL', isolated.href);
    await getPool().query('CREATE SCHEMA ' + schema);
    for (const name of ['001_notification_foundation.sql', '008_phone_push.sql']) {
      await getPool().query(readFileSync('services/notifications/migrations/' + name, 'utf8'));
    }
  });
  beforeEach(async () => {
    await getPool().query('DELETE FROM notifications; DELETE FROM notification_devices; DELETE FROM notification_preferences');
  });
  afterAll(async () => { await getPool().query('DROP SCHEMA ' + schema + ' CASCADE'); await closePool(); vi.unstubAllEnvs(); });

  async function fixture() {
    const user = randomUUID();
    const devices = [randomUUID(), randomUUID(), randomUUID()].sort();
    await getPool().query("INSERT INTO notifications(user_id,kind,title) VALUES($1,'synthetic','Synthetic')", [user]);
    for (const id of devices) await getPool().query(
      "INSERT INTO notification_devices(device_id,user_id,platform,token) VALUES($1,$2,'android',$3)",
      [id, user, 'synthetic-token-' + id],
    );
    return devices;
  }

  it('continues through rejected registrations and deletes only confirmed expired tokens', async () => {
    const ids = await fixture();
    const outcomes = new Map(ids.map((id, i) => ['synthetic-token-' + id, ['rejected', 'gone', 'sent'][i] as 'rejected' | 'gone' | 'sent']));
    const notify = vi.fn(async (token: string) => outcomes.get(token)!);
    expect(await sendPhonePushes({ notify })).toBe(1);
    expect(notify).toHaveBeenCalledTimes(3);
    const remaining = await getPool().query('SELECT device_id FROM notification_devices ORDER BY device_id');
    expect(remaining.rows.map(row => row.device_id)).toEqual([ids[0], ids[2]]);
    expect((await getPool().query('SELECT phone_push_due FROM notifications')).rows[0].phone_push_due).toBe(false);
    expect(await sendPhonePushes({ notify })).toBe(0);
    expect(notify).toHaveBeenCalledTimes(3);
  });

  it('retains pending work after a temporary provider failure and retries successfully', async () => {
    await fixture();
    const failed = vi.fn(async () => 'retry' as const);
    await expect(sendPhonePushes({ notify: failed })).rejects.toThrow('Phone push temporarily unavailable');
    expect((await getPool().query('SELECT phone_push_due FROM notifications')).rows[0].phone_push_due).toBe(true);
    expect((await getPool().query('SELECT count(*)::int AS n FROM notification_devices')).rows[0].n).toBe(3);
    const recovered = vi.fn(async () => 'sent' as const);
    expect(await sendPhonePushes({ notify: recovered })).toBe(3);
    expect(await sendPhonePushes({ notify: recovered })).toBe(0);
    expect(recovered).toHaveBeenCalledTimes(3);
  });
});
