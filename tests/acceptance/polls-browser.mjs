/* Rendered component acceptance over synthetic HTTP. No real gateway or phone is exercised. */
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
let polls = [], writes = [], offline = false, closeDenied = false, removed = false;
let failCreate = false, hold, release;

async function waitForHeldRead() {
  const deadline = Date.now() + 5000;
  while (!release && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(release, 'The fixture did not receive the held read');
}
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://fixture');
  if (url.pathname === '/') {
    response.setHeader('Content-Type', 'text/html');
    return response.end('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/screen.css"><style>body{margin:12px;font-family:system-ui,sans-serif}</style></head><body><div id="root"></div><script type="module" src="/screen.js"></script></body></html>');
  }
  if (url.pathname === '/screen.css') {
    response.setHeader('Content-Type', 'text/css');
    return response.end(css);
  }
  if (url.pathname === '/screen.js') {
    response.setHeader('Content-Type', 'text/javascript');
    return response.end(script);
  }
  response.setHeader('Content-Type', 'application/json');
  const send = (status, body) => { response.statusCode = status; response.end(JSON.stringify(body)); };
  if (!request.headers.authorization?.startsWith('Bearer fixture-')) return send(401, {});
  if (removed) return send(403, { message: 'private error' });
  if (offline) return send(503, { message: 'private error' });
  const suffix = url.pathname.split('/polls')[1] ?? '';
  if (request.method === 'GET') {
    // Hold a snapshot so the test can release an older read after a write.
    if (!suffix && hold) {
      const snapshot = structuredClone(polls);
      hold = false;
      await new Promise(resolve => { release = resolve; });
      return send(200, { items: snapshot });
    }
    if (!suffix) {
      if (url.searchParams.has('cursor')) return send(200, { items: polls.slice(1) });
      return send(200, polls.length > 1 ? { items: polls.slice(0, 1), nextCursor: 'next' } : { items: polls });
    }
    const poll = polls.find(item => suffix === '/' + item.id);
    return send(poll ? 200 : 404, poll ?? {});
  }
  let raw = '';
  for await (const chunk of request) raw += chunk;
  const input = raw ? JSON.parse(raw) : undefined;
  const key = request.headers['idempotency-key'];
  assert.ok(key?.length >= 16);
  writes.push({ suffix, input, key });
  if (!suffix && request.method === 'POST') {
    if (failCreate) { failCreate = false; return send(503, {}); }
    const id = 'p' + polls.length;
    const poll = {
      id, ...input, createdAt: new Date().toISOString(), state: 'open',
      options: input.options.map((label, i) => ({ id: id + '-' + i, label, votes: 0 })),
      totalVotes: 0, myOptionId: null,
    };
    polls.unshift(poll);
    return send(201, poll);
  }
  const [, id, action] = suffix.split('/');
  const poll = polls.find(item => item.id === id);
  if (!poll) return send(404, {});
  if (action === 'vote') {
    for (const option of poll.options) option.votes = option.id === input.optionId ? 1 : 0;
    poll.totalVotes = 1;
    poll.myOptionId = input.optionId;
  } else if (action === 'close') {
    if (closeDenied) return send(403, { message: 'private error' });
    poll.state = 'closed';
    poll.result = poll.totalVotes ? 'winner' : 'no_votes';
    poll.winnerOptionId = poll.myOptionId;
  }
  send(200, poll);
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  for (const width of [1280, 390]) {
    polls = []; writes = []; offline = false; removed = false; closeDenied = false; release = undefined;
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const click = name => page.getByRole('button', { name, exact: true }).click();
    // These fixture controls simulate external changes even while a native dialog is open.
    const simulate = name => page.getByRole('button', { name, exact: true, includeHidden: true })
      .evaluate(element => element.click());
    const text = value => page.getByText(value, { exact: false }).first().waitFor();
    const fill = (label, value) => page.getByLabel(label, { exact: true }).fill(value);
    hold = true;
    await page.goto('http://127.0.0.1:' + server.address().port);
    await text('Loading polls');
    await waitForHeldRead();
    release(); release = undefined;
    await text('No polls yet');
    offline = true;
    await click('Refresh polls');
    await text('Could not update polls. Check your connection and try again.');
    offline = false;
    await click('Try again');
    await text('No polls yet');
    await click('New poll');
    await fill('Question', 'Where shall we meet?');
    await fill('Option 1', 'Park');
    await fill('Option 2', 'Cafe');
    await fill('Closing date', '2090-01-16');
    await fill('Closing time', '12:30');
    failCreate = true;
    await click('Create poll');
    await text('Could not update polls. Check your connection and try again.');
    await click('Create poll');
    await text('Where shall we meet?');
    assert.equal(writes[0].key, writes[1].key);
    hold = true;
    await simulate('Simulate live update');
    await waitForHeldRead();
    await click('Vote for Park');
    await text('Park · 1 votes · Your vote');
    release(); release = undefined;
    await text('Park · 1 votes · Your vote');
    const before = writes.length;
    await click('Close poll');
    await text('Close this poll permanently?');
    assert.equal(await page.getByRole('button', { name: 'Cancel', exact: true }).evaluate(element => element === document.activeElement), true);
    await click('Cancel');
    assert.equal(await page.getByRole('button', { name: 'Close poll', exact: true }).evaluate(element => element === document.activeElement), true);
    assert.equal(writes.length, before);
    closeDenied = true;
    await click('Close poll');
    await click('Confirm close');
    await text('Only the poll creator or circle owner can close this poll while an active member.');
    closeDenied = false;
    await click('Close poll');
    await click('Confirm close');
    await text('Winner · Park');
    if (process.env.POLL_UI_SCREENSHOT) {
      await page.screenshot({ path: process.env.POLL_UI_SCREENSHOT + '-' + width + '.png', fullPage: true });
    }
    assert.equal(await page.getByRole('button', { name: 'Vote for Park' }).count(), 0);
    for (const [status, hint] of [
      [401, 'Your session has expired. Sign in again.'],
      [403, 'Your session no longer has access. Sign in again.'],
    ]) {
      await simulate('Fail fixture session ' + status);
      await text(hint);
      assert.equal(await page.getByText('Where shall we meet?', { exact: true }).count(), 0);
      assert.equal(await page.getByText('Winner · Park', { exact: true }).count(), 0);
      await simulate('Restore fixture session');
      await text('Winner · Park');
    }
    await click('Back to polls');
    await click('New poll');
    await fill('Question', 'Second poll');
    await fill('Option 1', 'A');
    await fill('Option 2', 'B');
    await fill('Closing date', '2090-01-16');
    await fill('Closing time', '12:30');
    await click('Create poll');
    await text('Second poll');
    await click('Close poll');
    await click('Confirm close');
    await text('No votes');
    // Maximum-length words must wrap inside the phone-width layout.
    await click('Back to polls');
    await click('New poll');
    await fill('Question', 'Q'.repeat(200));
    await fill('Option 1', 'A'.repeat(120));
    await fill('Option 2', 'B');
    await fill('Closing date', '2090-01-16');
    await fill('Closing time', '12:30');
    await click('Create poll');
    await text('Q'.repeat(200));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    // A separate final tie arrives through the live update.
    polls.unshift({
      id: 'tie', question: 'Tie poll', createdAt: new Date().toISOString(),
      closesAt: '2090-01-16T12:30:00.000Z', state: 'closed', result: 'tie',
      options: [{ id: 'tie-a', label: 'A', votes: 1 }, { id: 'tie-b', label: 'B', votes: 1 }],
      tiedOptionIds: ['tie-a', 'tie-b'], winnerOptionId: null, totalVotes: 2, myOptionId: null,
    });
    await simulate('Simulate live update');
    await click('Back to polls');
    await text('It’s a tie');
    await click('Load more polls');
    await text('Park won');
    // Hold a live read, then switch accounts. Old data must not return to the new session.
    hold = true;
    await simulate('Simulate live update');
    await waitForHeldRead();
    await click('Switch fixture account');
    await text('Tie poll');
    release?.();
    removed = true;
    await click('Simulate live update');
    await text('You are no longer a member');
    assert.equal(await page.getByText('Tie poll', { exact: true }).count(), 0);
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.close();
  }
  console.log('Synthetic browser poll screens passed at desktop and phone widths. Gateway and physical phone acceptance remain separate.');
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
