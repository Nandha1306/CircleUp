import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium, type BrowserContext, type Page } from 'playwright-core';

const origin = 'http://localhost:5173';

/** Sign a seeded account in through the screen and retain its token only in memory. */
async function signIn(context: BrowserContext, email: string) {
  console.log('Opening seeded account sign-in');
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  await page.goto(origin);
  await page.getByLabel('Email', { exact: true }).fill(email);

  const requested = page.waitForResponse(response => response.url().endsWith('/v1/auth/otp/request'));
  await page.getByRole('button', { name: 'Request code', exact: true }).click();
  assert.equal((await requested).status(), 202);

  const mailbox = await fetch('http://127.0.0.1:5175/api/mailbox?email=' + encodeURIComponent(email));
  const messages = await mailbox.json() as { code: string }[];
  assert.ok(messages.length, 'The local fixture mailbox must contain the requested code');
  await page.getByLabel('Verification code').fill(messages.at(-1)!.code);

  const verified = page.waitForResponse(response => response.url().endsWith('/v1/auth/otp/verify'));
  await page.getByRole('button', { name: 'Verify and sign in', exact: true }).click();
  const body = await (await verified).json() as { accessToken: string };
  assert.ok(body.accessToken);
  await page.getByRole('button', { name: 'My circles', exact: true }).waitFor();
  console.log('Seeded account signed in');

  return { page, token: body.accessToken };
}

/** Send an authenticated request through the same gateway used by Swagger. */
async function api(
  page: Page,
  token: string,
  path: string,
  method = 'GET',
  data?: unknown,
  key?: string,
) {
  return page.request.fetch(origin + '/v1' + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + token,
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    ...(data === undefined ? {} : { data }),
  });
}

/** Open the seeded circle so its caller can join the event-started call. */
async function openCircle(page: Page) {
  await page.getByRole('button', { name: 'My circles', exact: true }).click();
  const circle = page.getByRole('article').filter({ hasText: 'CircleUp demo' });
  await circle.getByRole('button', { name: 'Open circle', exact: true }).click();
  await page.getByText('Live updates connected', { exact: true }).waitFor();
}

/** Exercise the documented operation through Swagger's Try it out controls. */
async function startFromDocs(
  context: BrowserContext,
  token: string,
  groupId: string,
  eventId: string,
  key: string,
) {
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  await page.goto(origin + '/docs');
  await page.getByRole('button', { name: 'Authorize', exact: true }).click();
  const dialog = page.locator('.dialog-ux');
  const bearer = dialog.locator('form').filter({ hasText: 'bearerAuth (http, Bearer)' });
  await bearer.locator('input').fill(token);
  await bearer.getByRole('button', { name: 'Apply credentials', exact: true }).click();
  await dialog.locator('button').filter({ hasText: /^Close$/ }).last().click();

  const operation = page.locator('.opblock').filter({
    has: page.getByText('/groups/{groupId}/events/{eventId}/call', { exact: true }),
  });
  await operation.locator('.opblock-summary').click();
  await operation.getByRole('button', { name: 'Try it out', exact: true }).click();
  await operation.locator('tr[data-param-name="groupId"] input').fill(groupId);
  await operation.locator('tr[data-param-name="eventId"] input').fill(eventId);
  await operation.locator('tr[data-param-name="Idempotency-Key"] input').fill(key);
  await operation.locator('textarea.body-param__text').fill(JSON.stringify({ mode: 'audio' }));

  const response = page.waitForResponse(result =>
    result.url().endsWith('/events/' + eventId + '/call') && result.request().method() === 'POST');
  await operation.getByRole('button', { name: 'Execute', exact: true }).click();
  const result = await response;
  assert.equal(result.status(), 201);
  const call = await result.json() as { callId: string; expiresAt: string };
  await page.close();

  return call;
}

/** Prove that an Events HTTP request rings another browser and both can join. */
async function main() {
  const browser = await chromium.launch({
    channel: process.env.A05_BROWSER_CHANNEL || (process.platform === 'win32' ? 'chrome' : undefined),
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  const options = { permissions: ['camera', 'microphone'] };
  let end: (() => Promise<void>) | undefined;

  try {
    const nandha = await signIn(await browser.newContext(options), 'nandha.demo@example.test');
    const pavi = await signIn(await browser.newContext(options), 'pavi.demo@example.test');
    const groups = await (await api(nandha.page, nandha.token, '/groups')).json();
    const group = groups.items.find((item: { name: string }) => item.name === 'CircleUp demo');
    assert.ok(group);

    const base = '/groups/' + group.id;
    const existing = await api(nandha.page, nandha.token, base + '/calls/active');
    if (existing.status() === 200) {
      const active = await existing.json();
      assert.ok(!active?.id, 'End the demo circle call before running this acceptance check');
    }

    await openCircle(nandha.page);
    const docs = await (await nandha.page.request.get(origin + '/docs/openapi.json')).json();
    assert.equal(docs.paths['/groups/{groupId}/events/{eventId}/call'].post.operationId, 'startEventCall');
    const eventResponse = await api(nandha.page, nandha.token, base + '/events', 'POST', {
      title: 'CU-059 browser acceptance ' + randomUUID(),
      place: 'Local test',
      startsAt: new Date(Date.now() + 3_600_000).toISOString(),
      timeZone: 'Asia/Kolkata',
      reminderMinutes: [],
    }, randomUUID());
    assert.equal(eventResponse.status(), 201);
    const event = await eventResponse.json();
    const path = base + '/events/' + event.id + '/call';
    const key = randomUUID();
    const call = await startFromDocs(nandha.page.context(), nandha.token, group.id, event.id, key);
    assert.ok(call.callId);
    assert.ok(Number.isFinite(Date.parse(call.expiresAt)));

    end = async () => {
      const response = await api(nandha.page, nandha.token, base + '/calls/' + call.callId, 'DELETE');
      assert.equal(response.status(), 204);
    };

    const repeated = await api(nandha.page, nandha.token, path, 'POST', { mode: 'audio' }, key);
    assert.equal(repeated.status(), 201);
    assert.deepEqual(await repeated.json(), call);
    const active = await api(nandha.page, nandha.token, base + '/calls/active');
    assert.equal(active.status(), 200);
    assert.equal((await active.json()).id, call.callId);

    const ringing = pavi.page.getByRole('region', { name: 'Incoming calls' });
    await ringing.getByText('CircleUp demo is starting an audio call', { exact: true }).waitFor();
    await ringing.getByRole('button', { name: 'Answer', exact: true }).click();
    await nandha.page.getByRole('button', { name: 'Join', exact: true }).click();

    for (const page of [nandha.page, pavi.page]) {
      await page.getByRole('list', { name: 'People in the call' }).getByRole('listitem').nth(1).waitFor();
    }

    await end();
    end = undefined;
    console.log('CU-059 browser PASS: Nandha starts an event call through APISIX; retry/active match; Pavi rings; both join. Fake media, local accounts.');
  } finally {
    try {
      await end?.();
    } finally {
      await browser.close();
    }
  }
}

void main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
