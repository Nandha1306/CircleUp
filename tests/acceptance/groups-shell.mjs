// Start Vite on loopback so the development-only map is included.
import { createServer } from 'vite';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(new URL('../../.tmp/ni-acceptance/package.json',import.meta.url));
const { chromium } = require('playwright-core');
const server = await createServer({root:'apps/web',server:{host:'127.0.0.1',port:0}});
let browser;
try {
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  browser = await chromium.launch({channel:'chrome'});
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const group = {id:'group',name:'Garden',status:'active',memberCount:1,ownerId:'1'};
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.href.startsWith(origin) && !url.pathname.startsWith('/v1/')) return route.continue();
    if (url.port === '8102') return route.fulfill({json:{items:url.pathname.endsWith('/members') ? [] : [group]}});
    if (url.port === '8105') return route.fulfill({json:{shares:[],pins:[]}});
    return route.abort();
  });
  await page.goto(origin+'join#fixture-invite');
  const invitation = page.getByLabel('Invitation link or token');
  await invitation.waitFor();
  assert.equal(await invitation.inputValue(),'fixture-invite');
  assert.equal(new URL(page.url()).hash,'');
  await page.getByRole('button',{name:/Garden/}).click();
  const map = page.getByRole('img',{name:/Demo park map/});
  await map.waitFor();
  await page.getByText('No visible points or pins').waitFor();
  await page.getByRole('button',{name:'Overview'}).click();
  await map.waitFor({state:'detached'});
  assert.deepEqual(errors,[]);
  console.log('Join fragment, Groups, Park and map unmount passed with fixtures');
} finally {
  await browser?.close();
  await server.close();
}
