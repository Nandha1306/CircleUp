// Exercise real Swagger controls and PostgreSQL writes on a single rollback-only connection.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { getPool, checkDatabaseReady } from '../../services/notifications/src/db.ts';
import { register } from '../../services/notifications/src/routes.ts';
import Fastify from 'fastify';

const require = createRequire(new URL('../../.tmp/ni-acceptance/package.json',import.meta.url));
const {chromium} = require('playwright-core');
if (process.env.NODE_ENV === 'production' || !process.env.PGPASSWORD) throw Error('Local database password required');
process.env.NODE_ENV = 'test';
process.env.CIRCLEUP_LOCAL = '1';
process.env.DATABASE_URL = 'postgres://notifications_user@127.0.0.1:5433/circleup_notifications';
const pool = getPool();
const client = await pool.connect();
delete process.env.PGPASSWORD;
delete process.env.DATABASE_URL;
const app = Fastify();
let browser;
const user = '11111111-1111-4111-8111-111111111111';
const id = crypto.randomUUID();
const device = crypto.randomUUID();
try {
  await client.query('BEGIN');
  // Pin only this isolated process to the transaction. SQL and responses remain real.
  pool.query = client.query.bind(client);
  await checkDatabaseReady();
  await client.query("INSERT INTO notifications(id,user_id,kind,title,created_at) VALUES ($1,$2,'invite.created','Swagger fixture',now()+interval '1 minute')",[id,user]);
  register(app);
  const origin = await app.listen({port:0,host:'127.0.0.1'});
  browser = await chromium.launch({channel:'chrome'});
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  await page.route('**/*',route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  page.on('pageerror',error => console.log('Swagger error',error.message.slice(0,160)));
  await page.goto(origin+'/docs');
  await page.waitForLoadState('networkidle');
  console.log('Swagger operations',await page.locator('.opblock').evaluateAll(nodes => nodes.map(n=>n.id)));
  if (!await page.locator('.opblock').count()) console.log((await page.locator('body').innerText()).slice(0,200));
  async function execute(name,status,param,body) {
    const section = page.locator('#operations-Notifications-'+name);
    await section.locator('.opblock-summary-control').click();
    await section.locator('.try-out__btn').click();
    if (param) await section.locator('tr[data-param-in="path"] input').fill(param);
    if (body) await section.locator('textarea.body-param__text').fill(JSON.stringify(body));
    const response = page.waitForResponse(r => r.url().startsWith(origin+'/v1/'));
    await section.locator('button.execute').click();
    const result = await response;
    assert.equal(result.status(),status,name);
    console.log(name,status);
    return result;
  }
  const list = await execute('listNotifications',200);
  assert.ok((await list.json()).items.some(x => x.id === id && !x.read));
  await execute('markNotificationRead',204,id);
  await execute('upsertPushDevice',204,device,{platform:'android',token:'fixture-only-token-12345'});
  const prefs = {email:true,push:false,mutedGroupIds:[id]};
  const response = await execute('updateNotificationPreferences',200,undefined,prefs);
  assert.deepEqual(await response.json(),prefs);
  assert.equal((await client.query('SELECT is_read FROM notifications WHERE id=$1',[id])).rows[0].is_read,true);
  assert.equal((await client.query('SELECT user_id FROM notification_devices WHERE device_id=$1',[device])).rows[0].user_id,user);
} finally {
  await client.query('ROLLBACK');
  client.release();
  await browser?.close();
  await app.close();
  console.log('Test transaction rolled back');
}
