import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {chromium} from 'playwright-core';

// Run only against the existing loopback album demo, using an isolated browser.
// The media pipeline is real; Identity and Groups here are synthetic fixtures.
const input = process.argv[2], output = process.argv[3];
if (!input || !output) throw new Error('Usage: node --import tsx scripts/media-performance-browser.mts <fixture.jpg> <report.json>');
const bytes = await readFile(input);
assert.equal(bytes.length, 10_000_000);
const browser = await chromium.launch({channel: 'chrome', headless: true});
try {
  const context = await browser.newContext({acceptDownloads: true, viewport: {width: 1440, height: 1000}});
  const page = await context.newPage();
  page.on('console', message => { if (message.type() === 'error') console.error(message.text()); });
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://localhost:5173/');
  await page.getByLabel('Email address').fill('album-demo@example.org');
  await page.getByRole('button', {name: 'Send sign-in code'}).click();
  await page.getByLabel('Six-digit email code').fill('111222');
  await page.getByRole('button', {name: 'Open my groups'}).click();
  await page.getByLabel('Choose group').selectOption({label: 'Weekend crew'});
  await page.getByRole('button', {name: 'Export image timing evidence'}).waitFor();
  const moduleUrl = '/@fs/' + resolve('packages/media-client/timing.ts').replaceAll('\\', '/');
  await page.evaluate(async url => {
    const {photoTimings} = await import(/* @vite-ignore */ url);
    photoTimings.enable({platform: 'web', deviceModel: 'isolated desktop Chrome', osVersion: 'Windows',
      build: 'release 8979a33 plus local A07 changes', sourceKind: 'synthetic',
      network: {kind: 'unshaped-local', uploadMbps: null, downloadMbps: null, rttMs: null, lossPercent: null}});
  }, moduleUrl);
  const batch = Date.now();
  try {
    for (let trial = 1; trial <= 3; trial++) {
      await page.waitForFunction(() => !(document.querySelector('input[type=file]') as HTMLInputElement)?.disabled);
      await page.getByLabel('Choose photo', {exact: true}).setInputFiles({name: 'synthetic.jpg', mimeType: 'image/jpeg', buffer: bytes});
      await page.getByLabel('Caption', {exact: true}).fill(`Timing fixture ${batch}-${trial}`);
      await page.getByRole('button', {name: 'Upload photo', exact: true}).click();
      await page.locator('.photo-card').filter({hasText: `Timing fixture ${batch}-${trial}`}).scrollIntoViewIfNeeded();
      const deadline = Date.now() + 60_000;
      for (;;) {
        const report = await page.evaluate(async url => (await import(/* @vite-ignore */ url)).photoTimings.report(), moduleUrl);
        const row = report.samples[trial - 1];
        if (row && row.previewVisibleMs !== null && row.fullFileReadyMs !== null) break;
        if (Date.now() >= deadline) throw new Error(`Trial ${trial} did not finish within 60 seconds`);
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
  } catch (error) {
    const report = await page.evaluate(async url => (await import(/* @vite-ignore */ url)).photoTimings.report(), moduleUrl);
    await writeFile(output, JSON.stringify({...report, harnessFailure: 'browser-flow-failed'}, null, 2));
    throw error;
  }
  const download = page.waitForEvent('download');
  await page.getByRole('button', {name: 'Export image timing evidence'}).click();
  await (await download).saveAs(output);
  const report = JSON.parse(await readFile(output, 'utf8'));
  assert.equal(report.sampleCount, 3);
  assert.equal(report.incompleteCount, 0);
  assert.equal(report.acceptance, 'Pending');
  assert.equal(report.failedOrRetriedCount, 0);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({sampleCount: report.sampleCount, previewMs: report.previewMs,
    fullFileReadyMs: report.fullFileReadyMs, network: 'unshaped-local', acceptance: report.acceptance}));
} finally {
  await browser.close();
}
