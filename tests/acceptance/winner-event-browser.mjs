/* Web poll and event form over synthetic HTTP. No gateway or physical device. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const bundle = await build({
  entryPoints: ['tests/fixtures/poll-screen.tsx'], bundle: true, write: false, outdir: 'fixture-output',
  format: 'esm', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
});
const script = bundle.outputFiles.find(file => file.path.endsWith('.js')).text;
const css = bundle.outputFiles.find(file => file.path.endsWith('.css')).text;
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
function poll(n, state, result, question = 'Where shall we meet?') {
  return {
    id: id(n), question, state, result, closesAt: '2090-01-01T00:00:00Z',
    createdAt: '2026-01-01T00:00:00Z', ...(state === 'closed' ? { closedAt: '2026-01-02T00:00:00Z' } : {}),
    options: [{ id: id(n + 100), label: 'Park', votes: 2 }, { id: id(n + 200), label: 'Cafe', votes: 1 }],
    winnerOptionId: result === 'winner' ? id(n + 100) : null, tiedOptionIds: [], totalVotes: 3, myOptionId: null,
  };
}
let polls, writes, failure, held, release;
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://fixture');
  const send = (status, body) => {
    response.statusCode = status;
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(body));
  };
  if (url.pathname === '/') {
    response.setHeader('Content-Type', 'text/html');
    return response.end('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/screen.css"><style>body{margin:12px;font-family:system-ui,sans-serif}</style></head><body><div id="root"></div><script type="module" src="/screen.js"></script></body></html>');
  }
  if (url.pathname === '/screen.js' || url.pathname === '/screen.css') {
    response.setHeader('Content-Type', url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css');
    return response.end(url.pathname.endsWith('.js') ? script : css);
  }
  if (!request.headers.authorization?.startsWith('Bearer fixture-')) return send(401, {});
  if (request.method === 'GET' && url.pathname.includes('/polls')) {
    const suffix = url.pathname.split('/polls')[1];
    const item = polls.find(value => suffix === '/' + value.id);
    return send(suffix ? item ? 200 : 404 : 200, suffix ? item ?? {} : { items: polls });
  }
  if (request.method === 'POST' && url.pathname.endsWith('/events')) {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const input = JSON.parse(raw);
    writes.push({ input, key: request.headers['idempotency-key'] });
    if (held) await new Promise(resolve => { release = resolve; });
    if (failure) return send(failure.status, { code: failure.code });
    return send(201, { id: id(999), organizerId: id(998), details: input, rsvpCounts: { yes: 0, no: 0, maybe: 0 } });
  }
  send(404, {});
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  for (const width of [1280, 390]) {
    polls = [poll(1, 'closed', 'winner'), poll(2, 'open'), poll(3, 'expired'),
      poll(4, 'closed', 'tie'), poll(5, 'closed', 'no_votes'), poll(6, 'closed', 'winner', 'Q'.repeat(200)),
      poll(7, 'closed', 'winner', 'Another winner')];
    writes = []; failure = undefined; held = false; release = undefined;
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const click = name => page.getByRole('button', { name, exact: true }).click();
    const field = label => page.getByLabel(label, { exact: true });
    const text = value => page.getByText(value, { exact: false }).first().waitFor();
    // Open polls are listed first, so the fixture's second poll is the first row.
    const row = n => page.locator('.poll-row button').nth([1, 0, 2, 3, 4, 5, 6][n]);
    const open = async n => {
      await row(n).click();
      await text('Results');
    };
    await page.goto('http://127.0.0.1:' + server.address().port);
    await open(0);
    await click('Create event from winner');
    assert.equal(await field('Event title').inputValue(), polls[0].question);
    assert.equal(await field('Place').inputValue(), 'Park');
    assert.equal(await field('Event date').inputValue(), '');
    assert.equal(await field('Event time').inputValue(), '');
    assert.equal(await field('Reminder minutes before (blank for none)').inputValue(), '60');
    assert.equal(await field('Timezone (IANA)').inputValue(), await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone));
    await click('Cancel');
    assert.equal(writes.length, 0);
    await click('Create event from winner');
    await field('Event title').fill('Edited title');
    await field('Place').fill('Library');
    await field('Event date').fill('2028-02-29');
    await field('Event time').fill('12:00');
    await field('Timezone (IANA)').fill('Asia/Kolkata');
    await field('Reminder minutes before (blank for none)').fill('');
    if (process.env.WINNER_UI_SCREENSHOT) await page.screenshot({ path: process.env.WINNER_UI_SCREENSHOT + '-draft-' + width + '.png', fullPage: true });
    failure = { status: 503 };
    await click('Create event');
    await text('Could not create the event');
    failure = undefined;
    held = true;
    await click('Create event');
    await page.getByRole('button', { name: 'Creating…' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Creating…' }).isDisabled(), true);
    const deadline = Date.now() + 5000;
    while (!release && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(release);
    release(); release = undefined; held = false;
    await text('Event created · Edited title');
    assert.equal(writes.length, 2);
    assert.equal(writes[0].key, writes[1].key);
    assert.deepEqual(writes[1].input, {
      title: 'Edited title', place: 'Library', timeZone: 'Asia/Kolkata',
      startsAt: '2028-02-29T06:30:00.000Z', reminderMinutes: [], sourcePollId: id(1),
    });
    if (process.env.WINNER_UI_SCREENSHOT) await page.screenshot({ path: process.env.WINNER_UI_SCREENSHOT + '-success-' + width + '.png', fullPage: true });
    await click('Done');
    assert.equal(await page.getByRole('button', { name: 'Create event from winner' }).count(), 0);
    for (const n of [1, 2, 3, 4]) {
      await click('Back to polls');
      await row(n).click();
      await page.locator('.poll-detail').waitFor();
      assert.equal(await page.getByRole('button', { name: 'Create event from winner' }).count(), 0);
    }
    await click('Back to polls');
    await open(5);
    await click('Create event from winner');
    assert.equal((await field('Event title').inputValue()).length, 200);
    await field('Event date').fill('2028-02-29');
    await field('Event time').fill('12:00');
    await click('Create event');
    await text('title of up to 120');
    await field('Event title').fill('Short');
    failure = { status: 409, code: 'POLL_EVENT_EXISTS' };
    await click('Create event');
    await text('An event already exists');
    await click('Done');
    assert.equal(await page.getByRole('button', { name: 'Create event from winner' }).count(), 0);
    await click('Back to polls');
    await open(6);
    for (const status of [401, 403]) {
      await click('Create event from winner');
      await field('Event date').fill('2028-02-29');
      await field('Event time').fill('12:00');
      failure = { status };
      await click('Create event');
      await text(status === 401 ? 'Your session has expired' : 'You no longer have access');
      assert.equal(await field('Event title').count(), 0);
      await click('Done');
      failure = undefined;
    }
    await click('Create event from winner');
    await field('Event date').fill('2028-02-29');
    await field('Event time').fill('12:00');
    held = true;
    await click('Create event');
    const switchedDeadline = Date.now() + 5000;
    while (!release && Date.now() < switchedDeadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(release);
    await click('Switch fixture account');
    await page.locator('.poll-row').first().waitFor();
    release(); release = undefined; held = false;
    assert.equal(await page.getByText('Event created', { exact: false }).count(), 0);
    assert.equal(await field('Event title').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('Winner event browser fixture passed at 1280 and 390 pixels.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
