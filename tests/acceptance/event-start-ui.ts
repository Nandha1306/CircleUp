import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium, type BrowserContext, type Page, type Route } from 'playwright-core';

const origin = 'http://localhost:5173';

async function signIn(context: BrowserContext, email: string) {
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  await page.goto(origin);
  await page.getByLabel('Email', { exact: true }).fill(email);
  const requested = page.waitForResponse(response => response.url().endsWith('/v1/auth/otp/request'));
  await page.getByRole('button', { name: 'Request code', exact: true }).click();
  assert.equal((await requested).status(), 202);
  const mailbox = await fetch('http://127.0.0.1:5175/api/mailbox?email=' + encodeURIComponent(email));
  const messages = await mailbox.json() as { code: string }[];
  assert.ok(messages.length);
  await page.getByLabel('Verification code').fill(messages.at(-1)!.code);
  const verified = page.waitForResponse(response => response.url().endsWith('/v1/auth/otp/verify'));
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  const session = await (await verified).json() as { accessToken: string };
  assert.ok(session.accessToken);
  await page.getByRole('button', { name: 'My circles', exact: true }).waitFor();
  return { page, token: session.accessToken };
}

async function activeCall(page: Page, token: string, groupId: string) {
  const response = await page.request.get(
    origin + '/v1/groups/' + groupId + '/calls/active',
    { headers: { Authorization: 'Bearer ' + token } },
  );
  assert.ok(response.status() === 200 || response.status() === 404);
  return response.status() === 200 ? await response.json() as { id: string; mode?: string } : undefined;
}

async function joinBoth(caller: Page, receiver: Page) {
  const incoming = receiver.getByRole('region', { name: 'Incoming calls' });
  await incoming.getByRole('button', { name: 'Answer', exact: true }).click();
  for (const page of [caller, receiver]) {
    await page.getByRole('list', { name: 'People in the call' }).getByRole('listitem').nth(1).waitFor();
  }
}

async function finishCall(caller: Page, token: string, groupId: string,
  started: Awaited<ReturnType<typeof startMode>>, receiver: Page, leaveFirst: boolean) {
  if (leaveFirst) {
    await receiver.getByRole('article', { name: 'Calls' }).getByRole('button', { name: 'Leave call', exact: true }).click();
    await receiver.getByRole('article', { name: 'Calls' }).getByRole('button', { name: 'Join', exact: true }).waitFor();
  }
  const ended = caller.waitForResponse(response => response.url().endsWith('/calls/' + started.id) &&
    response.request().method() === 'DELETE');
  await started.calls.getByRole('button', { name: 'End for everyone', exact: true }).click();
  await started.calls.getByRole('button', { name: 'End call', exact: true }).click();
  assert.equal((await ended).status(), 204);
  await started.panel.getByRole('button', { name: `Start ${started.mode} call`, exact: true }).waitFor();
  assert.equal(await activeCall(caller, token, groupId), undefined);
}

async function startMode(caller: Page, receiver: Page, token: string, groupId: string,
  eventId: string, mode: 'audio' | 'video', loseFirstResponse: boolean, ownedCallIds: Set<string>, decline = false) {
  const panel = caller.getByRole('region', { name: 'Circle events' });
  const start = panel.getByRole('button', { name: `Start ${mode} call`, exact: true });
  const seen: Array<{ key: string; body: string; status: number; callId: string }> = [];
  let drop = loseFirstResponse;
  const intercept = async (route: Route) => {
    const request = route.request();
    if (!request.url().endsWith(`/events/${eventId}/call`)) return route.continue();
    const response = await route.fetch();
    const body = await response.json() as { callId: string };
    seen.push({ key: request.headers()['idempotency-key'] ?? '', body: request.postData() ?? '',
      status: response.status(), callId: body.callId });
    ownedCallIds.add(body.callId);
    if (drop) {
      drop = false;
      await route.abort('failed');
      return;
    }
    await route.fulfill({ response });
  };
  await caller.route('**/events/*/call', intercept);
  try {
    await start.click();
    if (loseFirstResponse) {
      await panel.getByRole('alert').waitFor();
      await panel.getByRole('button', { name: 'Try again', exact: true }).click();
    }
    if (decline) await caller.getByRole('button', { name: 'Leave call' }).waitFor();
    else await joinBoth(caller, receiver);
    assert.equal(seen.length, loseFirstResponse ? 2 : 1);
    assert.ok(seen[0].key);
    assert.ok(seen.every(request => request.key === seen[0].key), 'Retry must reuse the original idempotency key');
    assert.ok(seen.every(request => request.body === JSON.stringify({ mode }) && request.status === 201));
    assert.ok(seen.every(request => request.callId === seen[0].callId), 'Retry must return original call ID');
    const active = await activeCall(caller, token, groupId);
    assert.equal(active?.id, seen[0].callId);
    assert.equal(active?.mode, mode);
    return { id: seen[0].callId, mode, calls: caller.getByRole('article', { name: 'Calls' }), panel };
  } finally {
    await caller.unroute('**/events/*/call', intercept);
  }
}

async function main() {
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(process.env.CU122_CALL_ACCEPTANCE, '1');
  const browser = await chromium.launch({
    channel: process.env.A05_BROWSER_CHANNEL || (process.platform === 'win32' ? 'chrome' : undefined),
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  const contextOptions = { permissions: ['camera', 'microphone'] };
  let caller: Awaited<ReturnType<typeof signIn>> | undefined;
  let groupId: string | undefined;
  const ownedCallIds = new Set<string>();
  try {
    caller = await signIn(await browser.newContext(contextOptions), 'nandha.demo@example.test');
    const receiver = await signIn(await browser.newContext(contextOptions), 'pavi.demo@example.test');
    const groupResponse = await caller.page.request.get(origin + '/v1/groups', {
      headers: { Authorization: 'Bearer ' + caller.token },
    });
    const groups = await groupResponse.json() as { items: { id: string; name: string }[] };
    const group = groups.items.find(item => item.name === 'CircleUp demo');
    assert.ok(group);
    groupId = group.id;
    const existing = await activeCall(caller.page, caller.token, group.id);
    assert.equal(existing, undefined, 'End the demo circle call before running this acceptance check');

    await caller.page.getByRole('button', { name: 'My circles', exact: true }).click();
    const circle = caller.page.getByRole('article').filter({ hasText: 'CircleUp demo' });
    await circle.getByRole('button', { name: 'Open circle', exact: true }).click();
    await caller.page.getByText('Live updates connected', { exact: true }).waitFor();
    const panel = caller.page.getByRole('region', { name: 'Circle events' });
    await panel.getByRole('button', { name: 'New event' }).click();
    const title = 'CU-122 start call ' + randomUUID();
    await panel.getByLabel('Event title').fill(title);
    await panel.getByLabel('Place', { exact: true }).fill('Local acceptance');
    await panel.getByLabel('Date', { exact: true }).fill('2027-01-16');
    await panel.getByLabel('Start time', { exact: true }).fill('12:30');
    const eventResponse = caller.page.waitForResponse(response =>
      response.url().endsWith('/events') && response.request().method() === 'POST');
    await panel.getByRole('button', { name: 'Create event', exact: true }).click();
    const created = await eventResponse;
    assert.equal(created.status(), 201);
    await panel.getByRole('heading', { name: title, exact: true }).waitFor();
    const event = await created.json() as { id: string };
    assert.ok(event.id);

    const audio = await startMode(caller.page, receiver.page, caller.token, group.id, event.id, 'audio', true, ownedCallIds);
    await audio.calls.getByRole('button', { name: 'Mute microphone', exact: true }).click();
    await audio.calls.getByRole('button', { name: 'Unmute microphone', exact: true }).waitFor();
    await finishCall(caller.page, caller.token, group.id, audio, receiver.page, true);
    ownedCallIds.delete(audio.id);
    console.log('PASS audio retry, ringing, both joined, mute, leave and end');

    const video = await startMode(caller.page, receiver.page, caller.token, group.id, event.id, 'video', false, ownedCallIds);
    await finishCall(caller.page, caller.token, group.id, video, receiver.page, true);
    ownedCallIds.delete(video.id);
    console.log('PASS video ringing, both joined, leave and end');

    const declined = await startMode(caller.page, receiver.page, caller.token, group.id, event.id, 'audio', false, ownedCallIds, true);
    const decline = receiver.page.waitForResponse(r => r.url().endsWith('/' + declined.id + '/decline'));
    await receiver.page.getByRole('region', { name: 'Incoming calls' })
      .getByRole('button', { name: 'Decline', exact: true }).click();
    assert.ok((await decline).ok());
    console.log('PASS decline');
    const declinedEnded = caller.page.waitForResponse(response =>
      response.url().endsWith('/calls/' + declined.id) && response.request().method() === 'DELETE');
    await declined.calls.getByRole('button', { name: 'End for everyone', exact: true }).click();
    await declined.calls.getByRole('button', { name: 'End call', exact: true }).click();
    assert.equal((await declinedEnded).status(), 204);
    await declined.panel.getByRole('button', { name: 'Start audio call', exact: true }).waitFor();
    assert.equal(await activeCall(caller.page, caller.token, group.id), undefined);
    ownedCallIds.delete(declined.id);

    if (process.env.CU122_REFRESH === '1') {
      await panel.getByRole('button', { name: 'Back to events' }).click();
      await receiver.page.getByText('Live updates connected', { exact: true }).waitFor();
      const receiverPanel = receiver.page.getByRole('region', { name: 'Circle events' });
      await receiverPanel.getByRole('button', { name: 'New event' }).click();
      const refreshTitle = 'CU-122 refresh ' + randomUUID();
      await receiverPanel.getByLabel('Event title').fill(refreshTitle);
      await receiverPanel.getByLabel('Place', { exact: true }).fill('Local acceptance');
      await receiverPanel.getByLabel('Date', { exact: true }).fill('2027-01-10');
      await receiverPanel.getByLabel('Start time', { exact: true }).fill('13:00');
      const refreshCreated = receiver.page.waitForResponse(response =>
        response.url().endsWith('/events') && response.request().method() === 'POST');
      await receiverPanel.getByRole('button', { name: 'Create event', exact: true }).click();
      const refreshResponse = await refreshCreated;
      assert.equal(refreshResponse.status(), 201);
      const refreshEvent = await refreshResponse.json() as { id: string };
      await receiverPanel.getByRole('heading', { name: refreshTitle, exact: true }).waitFor();
      const row = panel.getByRole('button').filter({ hasText: refreshTitle });
      await row.waitFor();
      assert.equal(await row.count(), 1);
      await receiverPanel.getByRole('button', { name: 'RSVP Yes', exact: true }).click();
      await row.getByText(/Yes 1.*Maybe 0/).waitFor();
      await row.click();
      await receiverPanel.getByRole('button', { name: 'RSVP Maybe', exact: true }).click();
      await panel.getByRole('button', { name: 'RSVP Maybe', exact: true }).getByText('1').waitFor();
      assert.equal(await panel.getByRole('button', { name: 'RSVP Yes', exact: true }).locator('span').innerText(), '0');
      const current = await receiver.page.request.get(`${origin}/v1/groups/${group.id}/events/${refreshEvent.id}`, {
        headers: { Authorization: 'Bearer ' + receiver.token },
      });
      const refreshed = await current.json() as { rsvpCounts: { yes: number; maybe: number } };
      assert.deepEqual(refreshed.rsvpCounts, { yes: 0, maybe: 1, no: 0 });
      console.log('PASS automatic event, list and detail RSVP updates and persistence');
      // Hold the next background response until the member leaves details.
      const page = caller.page;
      const path = '**/events/' + refreshEvent.id;
      const pending = page.waitForRequest(path);
      await page.route(path, async route => {
        const response = await route.fetch();
        await panel.getByRole('button', { name: 'Back to events' }).click();
        await route.fulfill({ response });
      }, { times: 1 });
      await pending;
      await row.getByText(/Yes 0.*Maybe 1/).waitFor();
      console.log('PASS returning to list during detail refresh');
    }
  } catch (error) {
    const location = error instanceof Error
      ? error.stack?.split('\n').find(line => line.includes('event-start-ui.ts:'))
      : undefined;
    console.error('Event start call acceptance failed:', error instanceof Error ? error.name : 'UnknownError',
      location ?? 'source location unavailable');
    throw error;
  } finally {
    if (caller && groupId) {
      for (const callId of ownedCallIds) {
        try {
          await caller.page.request.delete(`${origin}/v1/groups/${groupId}/calls/${callId}`, {
            headers: { Authorization: 'Bearer ' + caller.token },
          });
        } catch { /* Best effort for call IDs created by this run only. */ }
      }
    }
    await browser.close();
  }
}

void main().catch(() => { process.exitCode = 1; });
