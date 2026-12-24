import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';
import type { startLocalProviders } from '../../scripts/local/providers';

type Providers = Awaited<ReturnType<typeof startLocalProviders>>;

// Use an isolated circle so the removal test never alters a demo user's membership.
export async function verifyScreens(p: Providers, edge: string) {
  const original = globalThis.fetch;
  const directory = '.tmp/cu122-evidence';
  mkdirSync(directory, { recursive: true });

  const browser = await chromium.launch({
    channel:
      process.env.A05_BROWSER_CHANNEL || (process.platform === 'win32' ? 'chrome' : undefined),
  });

  try {
    globalThis.fetch = p.trustedFetch;
    const owner = await p.nativeLogin();
    const member = await p.nativeLogin();
    const third = await p.nativeLogin();
    const fourth = await p.nativeLogin();
    const group = await p.api(owner, edge, '/v1/groups', 'POST', { name: 'Weekend club' });
    assert.equal(group.status, 201);
    const base = '/v1/groups/' + group.body.id;

    const inviteMember = async (person: typeof member) => {
      const invite = await p.api(owner, edge, base + '/invites', 'POST', {
        channel: 'email',
        email: person.identity!.email,
      });

      assert.equal(invite.status, 201);

      const join = await p.api(
        person,
        edge,
        '/v1/groups/invites/response',
        'POST',
        { decision: 'accept' },
        invite.body.link,
      );

      assert.equal(join.status, 204);
    };

    await inviteMember(member);
    globalThis.fetch = original;
    const context = await browser.newContext({ locale: 'en-US' });
    const page = await context.newPage();
    const clock = await context.newCDPSession(page);
    await clock.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Kolkata' });
    page.setDefaultTimeout(25000);
    const pageErrors: string[] = [];

    page.on('console', message => {
      if (message.type() === 'error' && message.text().includes('same key')) {
        pageErrors.push('Duplicate React key');
      }
    });

    let idleCalls = 0;

    page.on('response', async response => {
      if (response.status() === 404 && response.url().endsWith('/calls/active')) {
        const problem = await response.json().catch(() => undefined);
        if (problem?.code === 'NO_ACTIVE_CALL') idleCalls++;
      }
    });

    page.on('pageerror', error => {
      pageErrors.push(error.name);
      console.log('Browser error', error.name, error.message.split('\n')[0].slice(0, 130));
    });

    page.on('response', response => {
      if (response.status() >= 400 && response.request().resourceType() === 'script') {
        console.log('Module request failed', response.status(), new URL(response.url()).pathname);
      }
    });

    const panel = page.getByRole('region', { name: 'Circle events' });
    const button = (name: string) => panel.getByRole('button', { name, exact: true });

    const photo = async (name: string) => {
      await panel.scrollIntoViewIfNeeded();

      const fits = await panel.evaluate(node => {
        const box = node.getBoundingClientRect();
        return (
          box.x >= 0 &&
          box.right <= window.innerWidth + 1 &&
          node.scrollWidth <= node.clientWidth + 1
        );
      });

      assert.ok(fits, name + ' overflows the viewport');
      await panel.screenshot({ path: directory + '/' + name + '.png', animations: 'disabled' });
    };

    let forming = true;

    const openCircle = async () => {
      await page.getByRole('button', { name: 'My circles', exact: true }).click();
      await page.getByRole('button', { name: 'Open circle', exact: true }).click();

      if (forming) {
        await page.getByText(/Events will appear when/).waitFor();
        assert.equal(await panel.count(), 0);
        await inviteMember(third);
        await inviteMember(fourth);
        forming = false;
        console.log('PASS forming guidance before activation');
      }

      await panel.waitFor();
      await page.getByText('Live updates connected', { exact: true }).waitFor();
    };

    const login = async () => {
      // Release restores a valid cookie session on reload.
      const emailInput = page.getByLabel('Email', { exact: true });
      await emailInput.or(page.getByRole('button', { name: 'My circles', exact: true })).waitFor();
      if (!(await emailInput.isVisible())) return openCircle();
      const email = member.identity!.email;
      // Only this newly created fixture account needs a fresh challenge after a page reload.
      await p.identityPool.query('DELETE FROM identity.email_challenges WHERE email=$1', [email]);
      const previous = p.mailbox.read(email).length;
      await page.getByLabel('Email', { exact: true }).fill(email);
      await page.getByRole('button', { name: 'Request code', exact: true }).click();
      await page.getByText('Code requested.', { exact: false }).waitFor();
      assert.ok(p.mailbox.read(email).length > previous);
      await page.getByLabel('Verification code').fill(p.mailbox.read(email).at(-1)!.code);
      await page.getByRole('button', { name: 'Verify and sign in' }).click();
      await openCircle();
    };

    await page.goto('http://localhost:5173');
    console.log('Member page loaded', await page.title());
    await login();
    await panel.getByText('No events yet').waitFor();
    await photo('empty');
    await button('New event').click();
    await button('Create event').click();
    await panel.getByRole('alert').waitFor();
    await panel.getByLabel('Event title').fill('Picnic by the lake');
    await panel.getByLabel('Place', { exact: true }).fill('Lakeside gardens');
    await panel.getByLabel('Date', { exact: true }).fill('2027-01-16');
    await panel.getByLabel('Start time').fill('12:30');
    await photo('create');
    const path = base + '/events';
    // Lose just the response after the server has committed. Retrying must return the same event.
    let committedId = '';

    await page.route(
      '**' + path,
      async route => {
        const result = await route.fetch();
        assert.equal(result.status(), 201);
        committedId = (await result.json()).id;
        await route.abort('failed');
      },
      { times: 1 },
    );

    await button('Create event').click();
    await panel.getByRole('alert').waitFor();
    assert.ok(committedId);

    const created = page.waitForResponse(
      r => r.url().endsWith(path) && r.request().method() === 'POST',
    );

    await button('Create event').click();
    const response = await created;
    assert.equal(response.status(), 201);
    const saved = await response.json();
    assert.equal(saved.id, committedId);
    console.log('PASS lost create response retried without duplicate');
    assert.equal(saved.details.startsAt, '2027-01-16T07:00:00.000Z');
    assert.match(await panel.locator('time').innerText(), /12:30/);
    console.log('PASS empty, validation, creation through APISIX, UTC and browser time');

    for (const answer of ['Yes', 'No', 'Maybe']) {
      const done = page.waitForResponse(
        r => r.url().endsWith('/rsvp') && r.status() !== 503 && r.request().method() === 'PUT',
      );

      if (answer === 'No') {
        await page.route('**/rsvp', route => route.fulfill({ status: 503, json: {} }), {
          times: 1,
        });
      }

      await button('RSVP ' + answer).click();
      if (answer === 'No') await button('Try again').click();
      assert.equal((await done).status(), 200);

      await button('RSVP ' + answer)
        .getByText('1')
        .waitFor();

      for (const choice of ['Yes', 'No', 'Maybe']) {
        assert.equal(
          await button('RSVP ' + choice)
            .locator('span')
            .innerText(),
          choice === answer ? '1' : '0',
        );
      }
    }

    await photo('details');

    const titles = [
      'Morning walk',
      'Pottery workshop',
      'Coffee and cards',
      'Film night',
      'Sunday lunch',
    ];

    for (const [index, title] of titles.entries()) {
      const result = await p.api(owner, edge, path, 'POST', {
        title,
        place: 'Community centre',
        timeZone: 'Asia/Kolkata',
        startsAt: '2027-01-' + (17 + index) + 'T07:00:00Z',
      });

      assert.equal(result.status, 201);
    }

    await page.reload();
    await login();
    await button('Load more events').waitFor();
    assert.equal(await panel.locator('.ev-row').count(), 5);

    for (const width of [1360, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await photo('list-' + width);
    }

    await page.route('**/events?*cursor=*', route => route.fulfill({ status: 503, json: {} }), {
      times: 1,
    });

    await button('Load more events').click();
    await button('Try again').click();
    await panel.getByText('Sunday lunch').waitFor();
    assert.equal(await panel.locator('.ev-row').count(), 6);

    assert.deepEqual(await panel.locator('.ev-row strong').allTextContents(), [
      'Picnic by the lake',
      ...titles,
    ]);

    await clock.send('Emulation.setTimezoneOverride', { timezoneId: 'UTC' });
    await panel.getByText('Picnic by the lake').click();
    await button('RSVP Maybe').getByText('1').waitFor();
    assert.match(await panel.locator('time').innerText(), /7:00\s*AM/);
    await clock.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Kolkata' });
    console.log('PASS same event reopened in UTC at 07:00 after 12:30 in Kolkata');
    await photo('details-320');
    await button('Back to events').click();
    await button('New event').click();
    await photo('create-320');
    await panel.getByLabel('Event title').fill('Cancelled draft');
    await panel.getByLabel('Place', { exact: true }).fill('Park');
    await panel.getByLabel('Date', { exact: true }).fill('2027-01-16');
    await panel.getByLabel('Start time').fill('12:30');
    await page.route('**' + path, route => route.fulfill({ status: 503, json: {} }), { times: 1 });
    await button('Create event').click();
    await panel.getByRole('alert').waitFor();
    await button('Cancel').click();
    await panel.getByRole('alert').waitFor({ state: 'hidden' });
    assert.equal(await button('Try again').count(), 0);
    console.log('PASS RSVP yes/no/maybe, reload and sign-in, pagination, details and four widths');

    // A single simulated outage verifies recovery. All saved data above came through APISIX.
    await page.route('**/events?*', route => route.fulfill({ status: 503, json: {} }), {
      times: 1,
    });

    await button('Refresh events').click();
    await panel.getByRole('alert').waitFor();
    await button('Try again').click();
    await panel.getByRole('alert').waitFor({ state: 'hidden' });
    await panel.getByText('Picnic by the lake').click();
    await button('RSVP Maybe').waitFor();
    // Simulate an expired sign-in and check that protected detail disappears.
    await page.route('**/rsvp', route => route.fulfill({ status: 401, json: {} }), { times: 1 });
    await button('RSVP Yes').click();
    await panel.getByText(/session has expired/i).waitFor();
    assert.equal(await panel.locator('time').count(), 0);
    console.log('PASS simulated expired session clears detail');
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await page.getByLabel('Email', { exact: true }).waitFor();
    await page.reload();
    await login();
    await panel.getByText('Picnic by the lake').click();
    await button('RSVP Maybe').waitFor();

    const removed = await p.api(
      owner,
      edge,
      base + '/members/' + member.identity!.userId,
      'DELETE',
    );

    assert.equal(removed.status, 204);
    const item = path + '/' + committedId;
    assert.equal((await p.api(owner, edge, item)).status, 200);
    assert.equal((await p.api(member, edge, path)).status, 403);
    assert.equal((await p.api(member, edge, item)).status, 403);
    assert.equal((await p.api(member, edge, item + '/rsvp', 'PUT', { choice: 'yes' })).status, 403);

    assert.equal(
      (await p.api(member, edge, item + '/call', 'POST', { mode: 'audio' })).status,
      403,
    );

    assert.equal((await p.api(member, edge, path, 'POST', saved.details)).status, 403);

    console.log(
      'PASS active circle after removal: owner 200, removed list/detail/RSVP/create/call 403',
    );

    console.log('Observed idle Calls 404 NO_ACTIVE_CALL responses:', idleCalls);
    await panel.getByText('Picnic by the lake').waitFor({ state: 'hidden' });
    assert.equal(await panel.locator('.ev-row').count(), 0);
    assert.deepEqual(pageErrors, []);
    console.log('PASS simulated 503 recovery and live removal revocation');
  } catch (error) {
    if (error instanceof Error) {
      console.error(
        'Screen check failed',
        error.name,
        error.stack?.split('\n').find(line => line.includes('event-screens.ts:')),
      );
    }

    throw error;
  } finally {
    globalThis.fetch = original;
    await browser.close();
  }
}
