import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const bundle = await build({
  entryPoints: ['tests/fixtures/album-delete-screen.tsx'],
  bundle: true,
  write: false,
  outdir: 'fixture',
  format: 'esm',
  jsx: 'automatic',
  loader: { '.svg': 'dataurl' },
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false' },
});

const javascript = bundle.outputFiles.find(file => file.path.endsWith('.js')).text;
const css = bundle.outputFiles.find(file => file.path.endsWith('.css')).text;
const id = '00000000-0000-4000-8000-000000000004';
let items = [{ id, status: 'rejected', caption: 'Synthetic delete test photo' }];
const writes = [];
let failNext = true;
let denyNext = false;

const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://fixture').pathname;

  if (path === '/') {
    response.setHeader('Content-Type', 'text/html');
    return response.end(
      '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/screen.css"><div id="root"></div><script type="module" src="/screen.js"></script>',
    );
  }

  if (path === '/screen.js' || path === '/screen.css') {
    response.setHeader('Content-Type', path.endsWith('.js') ? 'text/javascript' : 'text/css');
    return response.end(path.endsWith('.js') ? javascript : css);
  }

  response.setHeader('Content-Type', 'application/json');

  if (request.headers.authorization !== 'Bearer fixture-album-member') {
    response.statusCode = 401;
    return response.end('{}');
  }

  if (request.method === 'GET' && path.endsWith('/folders')) return response.end('{"items":[]}');

  if (request.method === 'DELETE') {
    const key = request.headers['idempotency-key'];
    writes.push({ path, key });

    if (typeof key !== 'string' || key.length < 16) {
      response.statusCode = 400;
      return response.end('{}');
    }

    if (denyNext) {
      denyNext = false;
      response.statusCode = 403;
      return response.end('{}');
    }

    if (failNext) {
      failNext = false;
      response.statusCode = 503;
      return response.end('{}');
    }

    items = [];
    response.statusCode = 204;
    return response.end();
  }

  return response.end(JSON.stringify({ items }));
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;

try {
  browser = await chromium.launch({
    channel: process.env.ALBUM_BROWSER_CHANNEL ?? 'chrome',
    headless: true,
  });

  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByText('Synthetic delete test photo', { exact: true }).waitFor();

  assert.equal(
    await page
      .getByRole('button', { name: 'Refresh album' })
      .evaluate(element => getComputedStyle(element).borderRadius),
    '9px',
    'actual scoped album styles are applied',
  );

  await page.getByRole('button', { name: 'Delete photo', exact: true }).click();
  const confirmation = page.getByRole('group', { name: 'Confirm photo deletion' });
  await confirmation.waitFor();
  mkdirSync('.tmp', { recursive: true });
  await page.screenshot({ path: '.tmp/album-delete-desktop.png', fullPage: true });
  await confirmation.getByRole('button', { name: 'Keep it', exact: true }).click();
  assert.equal(writes.length, 0);
  await page.getByRole('button', { name: 'Delete photo', exact: true }).click();
  await confirmation.getByRole('button', { name: 'Delete photo', exact: true }).click();
  await page.getByRole('alert').waitFor();
  assert.equal(writes.length, 1);
  await page.getByRole('button', { name: 'Delete photo', exact: true }).click();
  await confirmation.getByRole('button', { name: 'Delete photo', exact: true }).click();
  await page.getByRole('heading', { name: 'No photos yet' }).waitFor();
  assert.equal(writes.length, 2);
  assert.equal(writes[0].key, writes[1].key, 'manual retry reuses the operation key');
  assert.ok(writes[0].path.endsWith('/' + id));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: '.tmp/album-delete-mobile-width.png', fullPage: true });
  items = [{ id, status: 'rejected', caption: 'Synthetic delete test photo' }];
  denyNext = true;
  await page.reload();
  await page.getByRole('button', { name: 'Delete photo', exact: true }).click();
  await confirmation.getByRole('button', { name: 'Delete photo', exact: true }).click();
  await page.getByRole('alert').waitFor();
  await page.getByText('Synthetic delete test photo', { exact: true }).waitFor();
  assert.equal(writes.length, 3);
  await page.getByRole('button', { name: 'Delete photo', exact: true }).click();
  await confirmation.waitFor();
  await page.getByRole('button', { name: 'Switch fixture album', exact: true }).click();

  await page.waitForFunction(
    () => !document.querySelector('[aria-label="Confirm photo deletion"]'),
  );

  assert.equal(writes.length, 3, 'changing albums cancels confirmation without a mutation');

  console.log(
    'PASS: actual styled web Album confirmation/cancel, failed delete, stable-key retry, 204 success and empty state; desktop and phone-width screenshots. Synthetic HTTP, not deployed or native-device acceptance.',
  );
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
