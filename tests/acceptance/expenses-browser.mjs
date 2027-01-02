// React/browser smoke test over synthetic HTTP responses, not deployed acceptance.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const bundle = await build({
  entryPoints: ['tests/fixtures/expense-screen.tsx'],
  bundle: true,
  write: false,
  format: 'esm',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
});

const items = [];
const payments = [];
const writes = [];
let offline = false;

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://fixture');

  if (url.pathname === '/') {
    response.setHeader('Content-Type', 'text/html');
    return response.end(
      '<!doctype html><html><body><div id="root"></div><script type="module" src="/screen.js"></script></body></html>',
    );
  }

  if (url.pathname === '/screen.js') {
    response.setHeader('Content-Type', 'text/javascript');
    return response.end(bundle.outputFiles[0].text);
  }

  response.setHeader('Content-Type', 'application/json');

  if (!request.headers.authorization?.startsWith('Bearer fixture-')) {
    response.statusCode = 401;
    return response.end('{}');
  }

  if (offline) {
    response.statusCode = 503;
    return response.end('{}');
  }

  if (request.method === 'GET') {
    if (url.pathname.endsWith('/parent-payment-context'))
      return response.end(JSON.stringify({ currency: 'GBP', parents: [] }));
    if (url.pathname.endsWith('/balances'))
      return response.end(JSON.stringify({ currency: 'GBP', balances: [], suggestedPayments: [] }));
    return response.end(
      JSON.stringify({ items: url.pathname.endsWith('/expenses') ? items : payments }),
    );
  }

  let body = '';
  for await (const chunk of request) body += chunk;
  const input = body ? JSON.parse(body) : undefined;
  writes.push({ path: url.pathname, input, key: request.headers['idempotency-key'] });
  assert.ok(writes.at(-1).key?.length >= 16);

  if (url.pathname.endsWith('/confirm')) {
    assert.equal(input, undefined);
    const payment = payments.find(item => url.pathname.includes(item.id));
    payment.status = 'confirmed';
    return response.end(JSON.stringify(payment));
  }

  if (url.pathname.endsWith('/expenses')) {
    const result = {
      id: 'expense-' + items.length,
      ...input,
      currency: 'GBP',
      shares: [],
      createdAt: new Date().toISOString(),
    };

    items.unshift(result);
    response.statusCode = 201;
    return response.end(JSON.stringify(result));
  }

  const result = {
    id: 'payment-' + payments.length,
    ...input,
    fromUserId: request.headers.authorization.slice('Bearer fixture-'.length),
    status: 'pending',
  };

  payments.unshift(result);
  response.statusCode = 201;
  response.end(JSON.stringify(result));
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;

try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + server.address().port);
  // Amounts ask for the digits keyboard; free text must keep the letter keyboard.
  const inputMode = label => page.getByLabel(label, { exact: true }).getAttribute('inputmode');
  assert.equal(await inputMode('Total (GBP)'), 'decimal');
  assert.equal(await inputMode('Description'), null);
  await page.getByText('No expenses yet.', { exact: true }).waitFor();
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const fill = (label, value) => page.getByLabel(label, { exact: true }).fill(value);

  for (const mode of ['equal', 'fixed', 'percent']) {
    await fill('Description', 'Browser ' + mode);
    await fill('Total (GBP)', '10.01');
    if (mode !== 'equal') await click(mode);

    if (mode === 'fixed') {
      await fill('You (GBP)', '5.01');
      await fill('Member 2 (GBP)', '5.00');
    }

    if (mode === 'percent') {
      await fill('You (%)', '33.33');
      await fill('Member 2 (%)', '66.67');
    }

    await click('Save expense');

    await page
      .getByText('Browser ' + mode + ' · GBP 10.01 · Paid by You', { exact: true })
      .waitFor();

    assert.equal(writes.at(-1).input.totalMinor, '1001');
    assert.equal(writes.at(-1).input.split.mode, mode);
  }

  await click('Pay · Member 2');
  await fill('Payment (GBP)', '5.00');
  await click('Record payment');
  await page.getByText(/Payment recorded\. The recipient must confirm/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Confirm receipt', exact: true }).count(), 0);
  await click('Switch fixture account');
  await click('Confirm receipt');
  await page.getByText('Payment confirmed.', { exact: true }).waitFor();
  assert.equal(payments[0].status, 'confirmed');

  if (process.env.EXPENSE_UI_SCREENSHOT) {
    mkdirSync(dirname(process.env.EXPENSE_UI_SCREENSHOT), { recursive: true });
    await page.screenshot({ path: process.env.EXPENSE_UI_SCREENSHOT, fullPage: true });
  }

  offline = true;
  await click('Refresh expenses');
  await page.getByText('Expenses are unavailable. Try refreshing.', { exact: true }).waitFor();
  offline = false;
  await click('Refresh expenses');
  await page.getByText(/Browser equal · GBP 10.01/).waitFor();
  assert.deepEqual(errors, []);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  console.log(
    'Browser component smoke passed: equal/fixed/percent, decimal conversion, payment, recipient confirmation, account switch, unavailable/retry and phone-width layout. Synthetic HTTP fixture; gateway/device acceptance remains pending.',
  );
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
