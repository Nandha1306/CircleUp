import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';

const folder = 'docs v2/evidence/niviya';
mkdirSync(folder,{recursive:true});
const browser = await chromium.launch({channel:'chrome'});
const page = await browser.newPage({viewport:{width:1360,height:900}});
page.setDefaultTimeout(12000);
const dashboard = async path => (await fetch('http://127.0.0.1:5175/api/'+path)).json();
const button = name => page.getByRole('button',{name,exact:true});
const click = name => button(name).click();
const shot = name => page.locator('.member-workspace').screenshot({path:folder+'/'+name+'.png'});
async function login() {
  const email = (await dashboard('status')).accounts[2].email;
  await page.getByLabel('Email',{exact:true}).fill(email);
  const request = () => Promise.all([page.waitForResponse(r=>r.url().endsWith('/otp/request')),click('Request code')]);
  let [response] = await request();
  if (response.status() === 429) {
    const delay = Number(response.headers()['retry-after'] || 60);
    await page.waitForTimeout((delay + 1) * 1000);
    [response] = await request();
  }
  assert.equal(response.status(),202);
  const items = await dashboard('mailbox?email='+encodeURIComponent(email));
  await page.getByLabel('Verification code').fill(items.at(-1).code);
  await click('Verify and sign in');
  await button('Notifications').waitFor();
}
async function inbox() {
  await click('Notifications');
  const [response] = await Promise.all([page.waitForResponse(r=>r.url().endsWith('/v1/notifications')),click('Load inbox')]);
  assert.equal(response.status(),200);
  return (await response.json()).items.find(item=>item.kind==='local.demo');
}
try {
  await page.goto('http://localhost:5173');
  await login();
  const item = await inbox();
  assert.ok(item);
  const card = page.locator('article').filter({hasText:item.title});
  await card.waitFor();
  if (!item.read) await shot('inbox');
  if (!item.read) {
    await card.getByText('Mark read').click();
    await card.getByText('Read',{exact:true}).waitFor();
    console.log('Read update passed');
  }
  await click('Unread only');
  await card.waitFor({state:'hidden'});
  await click('Unread only');
  await click('Set preferences');
  await page.locator('select[name=email]').selectOption('on');
  await page.locator('select[name=push]').selectOption('off');
  await page.getByLabel('Replace all previous settings').check();
  await click('Save preferences');
  await page.getByText(/Preferences saved/).waitFor();
  if (!item.read) await shot('preferences');
  assert.equal(await page.getByLabel('Replace all previous settings').isChecked(),false);
  await click('Turn on notifications in this browser');
  await page.getByText(/Notifications are blocked/).waitFor();
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  if (!item.read) await shot('mobile');
  await card.getByText('Open my circles').click();
  await page.locator('section[aria-label=Groups]').waitFor();
  console.log('Preferences, unavailable push, responsive layout and navigation passed');
  await page.reload();
  await button('Request code').or(button('Notifications')).waitFor();
  if (await button('Request code').isVisible()) {
    await page.waitForTimeout(61000);
    await login();
  }
  const saved = await inbox();
  assert.equal(saved.id,item.id);
  assert.equal(saved.read,true);
  await card.getByText('Read',{exact:true}).waitFor();
  if (!item.read) await shot('after-refresh');
  console.log('Same record read after reload');

  // Synthetic responses below exercise states absent from the single seeded page.
  let scenario = 'offline';
  await page.route('**/v1/notifications*',route => {
    if (scenario === 'offline') return route.abort();
    if (scenario === 'empty') return route.fulfill({json:{items:[]}});
    const cursor = new URL(route.request().url()).searchParams.get('cursor');
    return route.fulfill({json:cursor === 'next' ?
      {items:[{...item,read:true},{...item,id:'second',title:'Second page',read:false}]} :
      {items:[{...item,read:false},{...item,read:false}],nextCursor:'next'}});
  });
  await click('Refresh inbox');
  await page.getByText(/Cannot reach the service/).waitFor();
  scenario = 'empty';
  await click('Refresh inbox');
  await page.getByText('No notifications yet.').waitFor();
  scenario = 'pages';
  await click('Refresh inbox');
  await page.getByText('1 unread on loaded pages').waitFor();
  await click('More');
  await page.getByText('Second page').waitFor();
  await page.getByText('1 unread',{exact:true}).waitFor();
  await card.getByText('Read',{exact:true}).waitFor();
  assert.equal(await card.count(),1);
  await button('More').waitFor({state:'hidden'});
  console.log('Fixture offline, empty, pagination and overlapping rows passed');
} catch (error) {
  console.error(error.name, error.stack.split('\n').filter(line=>line.includes('notifications-browser.mjs')).at(-1));
  process.exitCode=1;
} finally { await browser.close(); }
