import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { build } from 'esbuild';
import sharp from 'sharp';
import { chromium } from 'playwright-core';

const bundle = await build({
  entryPoints: ['tests/fixtures/folder-cover-screen.tsx'],
  bundle: true,
  write: false,
  outdir: 'fixture',
  format: 'esm',
  jsx: 'automatic',
  loader: { '.svg': 'dataurl' },
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false' },
});

const js = bundle.outputFiles.find(file => file.path.endsWith('.js')).text;
const css = bundle.outputFiles.find(file => file.path.endsWith('.css')).text;
const group = '00000000-0000-4000-8000-000000000003';
const photoId = '00000000-0000-4000-8000-000000000004';
const folderId = '00000000-0000-4000-8000-000000000005';

const image = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#b4cbb8' } })
  .webp()
  .toBuffer();

const photo = { id: photoId, status: 'ready', caption: 'Synthetic trip photo', folderId: null };
let folders = [];
let failCreate = true;
let releaseCover;
const writes = [];
const reads = [];

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://fixture');

  if (url.pathname === '/') {
    response.setHeader('Content-Type', 'text/html');
    return response.end(
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>',
    );
  }

  if (url.pathname === '/fixture.js' || url.pathname === '/fixture.css') {
    response.setHeader(
      'Content-Type',
      url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css',
    );

    return response.end(url.pathname.endsWith('.js') ? js : css);
  }

  response.setHeader('Content-Type', 'application/json');

  if (request.headers.authorization !== 'Bearer fixture-folder-member') {
    response.statusCode = 401;
    return response.end('{}');
  }

  reads.push({
    path: url.pathname,
    method: request.method,
    filter: url.searchParams.get('folderId'),
  });

  if (url.pathname.endsWith('/content')) {
    response.setHeader('Content-Type', 'image/webp');
    return response.end(image);
  }

  if (request.method === 'GET') {
    if (url.pathname.endsWith('/folders')) return response.end(JSON.stringify({ items: folders }));
    const filter = url.searchParams.get('folderId');
    return response.end(
      JSON.stringify({
        items:
          !filter || (filter === 'unfiled' ? !photo.folderId : photo.folderId === filter)
            ? [photo]
            : [],
      }),
    );
  }

  let raw = '';
  for await (const chunk of request) raw += chunk;
  const body = raw ? JSON.parse(raw) : undefined;
  const key = request.headers['idempotency-key'];

  if (typeof key !== 'string' || key.length < 16) {
    response.statusCode = 400;
    return response.end('{}');
  }

  writes.push({ method: request.method, path: url.pathname, body, key });

  if (url.pathname.endsWith('/folders') && request.method === 'POST') {
    if (failCreate) {
      failCreate = false;
      response.statusCode = 503;
      return response.end('{}');
    }

    folders.push({
      id: folderId,
      groupId: group,
      name: body.name,
      coverPhotoId: null,
      createdAt: '2026-12-24T00:00:00.000Z',
    });

    response.statusCode = 201;
    return response.end(JSON.stringify(folders[0]));
  }

  if (url.pathname.endsWith('/folder')) {
    photo.folderId = body.folderId;
    response.statusCode = 204;
    return response.end();
  }

  if (url.pathname.endsWith('/cover')) {
    if (body.photoId)
      await new Promise(resolve => {
        releaseCover = resolve;
      });
    folders[0].coverPhotoId = body.photoId;
    return response.end(JSON.stringify(folders[0]));
  }

  if (request.method === 'PATCH') {
    folders[0].name = body.name;
    return response.end(JSON.stringify(folders[0]));
  }

  if (request.method === 'DELETE') {
    folders = [];
    photo.folderId = null;
    response.statusCode = 204;
    return response.end();
  }

  response.statusCode = 404;
  response.end('{}');
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;

try {
  browser = await chromium.launch({
    channel: process.env.FOLDER_BROWSER_CHANNEL ?? 'chrome',
    headless: true,
  });

  const page = await browser.newPage({ viewport: { width: 1200, height: 1000 } });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.getByText('Synthetic trip photo', { exact: true }).waitFor();
  assert.equal(writes.length, 0);

  const focused = locator => locator.evaluate(element => element === document.activeElement);
  const newFolder = page.getByRole('button', { name: 'New folder', exact: true });
  await newFolder.click();
  assert.equal(await focused(page.getByLabel('Folder name', { exact: true })), true);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(await focused(newFolder), true, 'cancel returns the focus');
  await newFolder.click();
  await page.getByLabel('Folder name', { exact: true }).fill('Trips');
  await page.getByRole('button', { name: 'Create folder', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'Media folders are unavailable' }).waitFor();
  await page.getByText('Synthetic trip photo', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Create folder', exact: true }).click();
  await page.getByRole('button', { name: 'Trips', exact: true }).waitFor();
  assert.equal(writes[0].key, writes[1].key, 'manual retry reuses the identical create key');
  await page.getByRole('button', { name: 'Move photo', exact: true }).click();
  assert.equal(await focused(page.getByLabel('Destination folder', { exact: true })), true);
  await page.getByLabel('Destination folder', { exact: true }).selectOption(folderId);
  await page.getByRole('button', { name: 'Save destination', exact: true }).click();
  await page.getByRole('button', { name: 'Set as folder cover', exact: true }).waitFor();
  assert.equal(await focused(page.getByRole('button', { name: 'Move photo', exact: true })), true);
  const coverRequested = page.waitForRequest(request => request.url().endsWith('/cover'));
  const coverFinished = page.waitForResponse(response => response.url().endsWith('/cover'));
  await page.getByRole('button', { name: 'Set as folder cover', exact: true }).click();
  await coverRequested;

  const filtered = page.waitForResponse(response =>
    response.url().includes('folderId=' + folderId),
  );

  await page.getByRole('button', { name: 'Trips', exact: true }).click();
  await filtered;
  const afterNavigation = reads.length;
  releaseCover();
  await coverFinished;
  await page.getByRole('button', { name: 'Clear folder cover', exact: true }).waitFor();

  assert.ok(
    reads
      .slice(afterNavigation)
      .every(read => !read.path.endsWith('/photos') || read.filter === folderId),
    'late cover completion cannot reload the old photo filter',
  );

  mkdirSync('.tmp', { recursive: true });
  await page.screenshot({ path: '.tmp/cu079-folders-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });

  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
    'owner folder controls fit phone width',
  );

  await page.screenshot({ path: '.tmp/cu079-folders-phone-width.png', fullPage: true });
  await page.setViewportSize({ width: 1200, height: 1000 });
  await page.getByRole('button', { name: 'Trips', exact: true }).click();
  await page.getByText('Synthetic trip photo', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Rename folder', exact: true }).click();
  await page.getByLabel('Folder name', { exact: true }).fill('Holiday');
  await page.getByRole('button', { name: 'Save folder name', exact: true }).click();
  await page.getByRole('button', { name: 'Holiday', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Clear folder cover', exact: true }).click();

  await page.waitForFunction(
    () =>
      !Array.from(document.querySelectorAll('button')).some(
        button => button.textContent === 'Clear folder cover',
      ),
  );

  await page.getByRole('button', { name: 'Delete folder', exact: true }).click();
  assert.equal(
    await focused(page.getByRole('button', { name: 'Confirm delete folder', exact: true })),
    false,
    'the deleting button never starts with the focus',
  );
  assert.equal(await focused(page.getByRole('button', { name: 'Cancel', exact: true })), true);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(folders.length, 1, 'cancel preserves folder');
  await page.getByRole('button', { name: 'Delete folder', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm delete folder', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm delete folder' }).waitFor({ state: 'detached' });
  assert.equal(
    await focused(page.getByRole('heading', { name: 'Folders' })),
    true,
    'a deleted folder has no button left, so the heading takes the focus',
  );
  await page.getByRole('button', { name: 'Unfiled', exact: true }).click();
  await page.getByText('Synthetic trip photo', { exact: true }).waitFor();
  assert.equal(folders.length, 0);
  assert.equal(photo.folderId, null);
  let releaseDownload;

  await page.route(
    '**/content?variant=download',
    route =>
      new Promise(resolve => {
        releaseDownload = () => {
          void route.abort().then(resolve);
        };
      }),
  );

  const downloadStarted = page.waitForRequest(request =>
    request.url().endsWith('/content?variant=download'),
  );

  await page.getByRole('button', { name: 'Download photo', exact: true }).click();
  await downloadStarted;
  await page.getByRole('button', { name: 'All photos', exact: true }).click();
  releaseDownload();
  await page.getByText('Synthetic trip photo', { exact: true }).waitFor();

  assert.equal(
    await page.getByRole('button', { name: 'Download photo', exact: true }).isEnabled(),
    true,
    'navigation clears cancelled download state',
  );

  const beforeMember = writes.length;
  await page.getByRole('button', { name: 'Switch fixture role', exact: true }).click();
  await page.getByText('Synthetic trip photo', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'New folder', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Move photo', exact: true }).count(), 0);
  assert.equal(writes.length, beforeMember);
  await page.setViewportSize({ width: 390, height: 844 });

  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
    'phone-width layout fits viewport',
  );

  assert.ok(
    reads.some(read => read.path.endsWith('/content')),
    'covers/photos use authenticated content route',
  );

  console.log(
    'PASS: actual styled web Album create retry/key reuse, move/cover/filter/rename/clear/cancel/delete-unfile, member read-only controls and phone-width layout. Synthetic HTTP; deployed and native-device acceptance remain pending.',
  );
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
