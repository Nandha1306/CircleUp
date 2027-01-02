import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

// Run a repository-root Vite server first. Every API response here is a fixture.
const origin = process.env.CIRCLEUP_REDESIGN_URL ?? 'http://127.0.0.1:5190';
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
const directory = '.tmp/redesign-evidence';
mkdirSync(directory, { recursive: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let registration;
  let answer;
  let eventFailure = false;
  let waitingLogin = false;
  let guardians = [];
  const circles = [{ id: 'fixture-circle', name: 'Goa crew', memberCount: 2, currency: 'INR', status: 'forming', ownerId: 'fixture-user' }];
  let createdCircle;
  let removedPeer = false;
  const membershipWrites = [];
  let circleFailure = false;
  const personalInvites = [{ id: 'personal-invite', groupName: 'Trek team' }];
  const joinRequests = [{ id: 'join-request', displayName: 'Waiting member' }];
  const invitationAnswers = [];
  const joinAnswers = [];
  const deletedCircles = [];
  let blockMode = false;
  let blockFailure = false;
  const blockList = [{ userId: 'blocked-fixture-person' }];
  const event = group => ({ id: 'fixture-event', organizerId: 'fixture-user', version: 1, canManage: true,
    details: { title: group === 'second' ? 'Tomorrow’s walk' : 'Sunset at Chapora Fort', place: 'Chapora Fort', startsAt: new Date(Date.now() + 3600000).toISOString(), timeZone: 'Asia/Kolkata' },
    rsvpCounts: { yes: 4, maybe: 1, no: 0 } });
  await page.route('**/v1/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (value, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
    if (path.endsWith('/auth/session/refresh')) return json({}, 401);
    if (path.endsWith('/auth/otp/request')) return route.fulfill({ status: 202, body: '{}' });
    if (path.endsWith('/auth/guardianship')) return json({ accountState: 'WAITING_FOR_PARENT', guardians, requests: [], children: [] });
    if (path.endsWith('/auth/guardian-links') && request.method() === 'POST') {
      guardians = [{ id: '11111111-1111-4111-8111-111111111111', status: 'PENDING', email: request.postDataJSON().email, createdAt: new Date().toISOString() }];
      return route.fulfill({ status: 204 });
    }
    if (path.includes('/auth/guardian-links/') && request.method() === 'DELETE') {
      guardians = [];
      return route.fulfill({ status: 204 });
    }
    if (path.endsWith('/auth/otp/verify')) {
      const body = request.postDataJSON();
      if (body.code === '000000') return json({ code: 'INVALID_OTP', message: 'private server details' }, 400);
      if (waitingLogin) {
        const claims = Buffer.from(JSON.stringify({ sub: 'fixture-child', sid: 'fixture-child-session', email: body.email, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
        return json({ accessToken: `fixture.${claims}.fixture`, accountState: 'WAITING_FOR_PARENT' });
      }
      if (!body.profile) return json({ code: 'PROFILE_REQUIRED' }, 400);
      registration = body;
      return json({ code: 'FIXTURE_STOP_AFTER_REGISTRATION' }, 503);
    }
    if (path.endsWith('/messages')) return json({ items: [{ id: 'preview-message', senderId: 'peer', body: 'Fixture recent chat', createdAt: new Date().toISOString() }] });
    if (path === '/v1/groups' && request.method() === 'GET') return circleFailure ? json({}, 503) : json({ items: circles });
    if (path === '/v1/groups/roster' && request.method() === 'POST') {
      const body = request.postDataJSON();
      const group = { ...circles[0], id: 'roster-circle', name: body.name };
      circles.push(group);
      return json({ group, invitations: [{ email: 'friend@example.test', link: 'https://fixture.example.test/join#private-roster-link', emailStatus: 'off' }] }, 201);
    }
    if (path.endsWith('/messages')) return json({ items: [{ id: 'preview-message', senderId: 'peer', body: 'Fixture recent chat', createdAt: new Date().toISOString() }] });
    if (path === '/v1/groups' && request.method() === 'POST') {
      createdCircle = request.postDataJSON();
      const saved = { ...circles[0], id: 'created-circle', name: createdCircle.name };
      circles.push(saved);
      return json(saved, 201);
    }
    if (path.endsWith('/invites/mine')) return json({ items: personalInvites });
    if (path.endsWith('/invites/personal-invite/response')) {
      invitationAnswers.push(request.postDataJSON());
      personalInvites.splice(0);
      circles.push({ ...circles[0], id: 'joined-circle', name: 'Trek team', ownerId: 'fixture-peer' });
      return json({ status: 'joined' });
    }
    if (path.endsWith('/join-requests/join-request')) {
      joinAnswers.push(request.postDataJSON());
      joinRequests.splice(0);
      return route.fulfill({ status: 204 });
    }
    if (path.endsWith('/join-approvals')) return json({ items: [], mine: [] });
    if (path.endsWith('/blocks')) return json({ items: blockMode ? blockList : [] });
    if (path.endsWith('/blocks/blocked-fixture-person') && request.method() === 'DELETE') {
      if (blockFailure) return json({}, 503);
      blockList.splice(0);
      return route.fulfill({ status: 204 });
    }
    if (path.endsWith('/members/fixture-peer') && request.method() === 'DELETE') {
      membershipWrites.push({ path, method: request.method() });
      removedPeer = true;
      const affected = circles.find(circle => path.includes('/' + circle.id + '/'));
      if (affected) affected.memberCount--;
      return route.fulfill({ status: 204 });
    }
    if (path.endsWith('/members')) return json({ items: [{ userId: 'fixture-user', role: 'owner', displayName: 'Fixture owner' }, ...removedPeer ? [] : [{ userId: 'fixture-peer', role: 'member', displayName: 'Fixture peer' }]] });
    if (path.endsWith('/invites') && request.method() === 'POST') return json({ link: 'https://fixture.example.test/join#private-fixture-link', emailStatus: 'off' }, 201);
    if (path.endsWith('/join-link')) return json({ link: null });
    if (path.endsWith('/join-requests')) return json({ items: joinRequests });
    const existingCircle = circles.find(item => path === '/v1/groups/' + item.id);
    if (existingCircle) {
      if (request.method() === 'DELETE') {
        deletedCircles.push(path);
        circles.splice(circles.indexOf(existingCircle), 1);
        return route.fulfill({ status: 204 });
      }
      if (request.method() === 'PATCH') {
        existingCircle.name = request.postDataJSON().name;
        return json(existingCircle);
      }
      return json(existingCircle);
    }
    const group = path.includes('/second/') ? 'second' : 'first';
    if (path.endsWith('/rsvp')) {
      answer = request.postDataJSON();
      return json({ ...event(group), rsvpCounts: { yes: 5, maybe: 1, no: 0 } });
    }
    if (path.endsWith('/events')) return eventFailure ? json({}, 503) : json({ items: [event(group)] });
    if (path.endsWith('/balances')) return json({ currency: 'INR', balances: [{ userId: 'fixture-user', netMinor: '143334' }], suggestedPayments: [] });
    return json({}, 404);
  });
  const fixture = origin + '/tests/fixtures/redesign-screen.html';
  await page.goto(fixture);
  await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor();
  await page.screenshot({ path: directory + '/web-sign-in.png', fullPage: true });
  await page.getByLabel('Email', { exact: true }).fill('new@example.test');
  await page.getByRole('button', { name: 'Send code', exact: true }).click();
  await page.getByLabel('Verification code').fill('1');
  assert.equal(await page.getByRole('button', { name: 'Continue', exact: true }).isDisabled(), true);
  await page.getByLabel('Verification code').fill('000000');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('alert').getByText('That code is invalid or expired. Check it or request a new code.').waitFor();
  assert.equal(await page.getByText('private server details').count(), 0);
  await page.getByLabel('Verification code').fill('123456');
  assert.equal(await page.getByLabel('Display name').count(), 0);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByLabel('Display name').fill('Fixture member');
  await page.getByLabel('Date of birth (YYYY-MM-DD)').fill('2000-01-01');
  await page.getByRole('checkbox', { name: 'I accept the terms and privacy policy', exact: true }).check();
  await page.screenshot({ path: directory + '/web-registration.png', fullPage: true });
  const creating = page.waitForResponse(response => response.url().endsWith('/otp/verify'));
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await creating;
  assert.equal(registration.profile.displayName, 'Fixture member');
  assert.equal(registration.code, '123456');
  waitingLogin = true;
  await page.goto(fixture);
  await page.getByLabel('Email', { exact: true }).fill('child@example.test');
  await page.getByRole('button', { name: 'Send code', exact: true }).click();
  await page.getByLabel('Verification code').fill('123456');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.locator('.member-auth-form').getByRole('heading', { name: 'Ask a parent', exact: true }).waitFor();
  await page.getByLabel('Parent email', { exact: true }).fill('parent@example.test');
  await page.screenshot({ path: directory + '/web-parent-request.png', fullPage: true });
  await page.getByRole('button', { name: 'Save parent request', exact: true }).click();
  await page.locator('.member-auth-form').getByRole('heading', { name: 'Waiting for approval', exact: true }).waitFor();
  assert.equal(await page.getByText('No invitation email is sent.', { exact: false }).count(), 1);
  await page.screenshot({ path: directory + '/web-parent-waiting.png', fullPage: true });
  await page.getByRole('button', { name: 'Cancel pending request', exact: true }).click();
  await page.locator('.member-auth-form').getByRole('heading', { name: 'Ask a parent', exact: true }).waitFor();
  waitingLogin = false;
  circleFailure = true;
  await page.goto(fixture + '?circles');
  await page.getByText('We couldn’t load your circles', { exact: true }).waitFor();
  circleFailure = false;
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await page.getByRole('button', { name: /Goa crew.*2 members/ }).waitFor();
  await page.screenshot({ path: directory + '/web-circle-list.png', fullPage: true });
  await page.getByRole('article', { name: 'Invitation to Trek team', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Accept invitation to Trek team', exact: true }).click();
  await page.getByRole('article', { name: 'Invitation to Trek team', exact: true }).waitFor({ state: 'detached' });
  assert.deepEqual(invitationAnswers, [{ decision: 'accept' }]);
  await page.locator('.all-circles-heading').getByRole('button', { name: 'New circle', exact: true }).click();
  await page.getByRole('dialog', { name: 'New circle', exact: true }).waitFor();
  await page.getByLabel('Group name', { exact: true }).fill('Draft circle');
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('dialog').count(), 0);
  assert.equal(await page.locator('.all-circles-heading').getByRole('button', { name: 'New circle', exact: true }).evaluate(element => element === document.activeElement), true);
  await page.locator('.all-circles-heading').getByRole('button', { name: 'New circle', exact: true }).click();
  assert.equal(await page.getByLabel('Group name', { exact: true }).inputValue(), 'Draft circle');
  await page.screenshot({ path: directory + '/web-circle-create.png', fullPage: true });
  await page.getByRole('button', { name: 'Create group', exact: true }).click();
  await page.getByRole('heading', { name: 'Draft circle', exact: true }).waitFor();
  assert.deepEqual(createdCircle, { name: 'Draft circle' });
  assert.equal(await page.getByRole('dialog').count(), 0);
  await page.getByRole('tab', { name: 'Members', exact: true }).click();
  await page.getByRole('button', { name: 'Join requests', exact: true }).click();
  await page.getByRole('button', { name: 'Approve Waiting member', exact: true }).click();
  await page.getByText('Nobody is waiting to join.', { exact: true }).waitFor();
  assert.deepEqual(joinAnswers, [{ decision: 'approve' }]);
  await page.getByRole('button', { name: 'Back to members', exact: true }).click();
  await page.getByRole('button', { name: 'Remove Fixture peer', exact: true }).click();
  await page.getByRole('dialog', { name: 'Confirm membership action', exact: true }).waitFor();
  assert.equal(membershipWrites.length, 0);
  await page.keyboard.press('Escape');
  assert.equal(membershipWrites.length, 0);
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  const invite = page.getByRole('dialog', { name: 'Invite people', exact: true });
  await invite.getByLabel('Email or phone with country code (blank for link)', { exact: true }).fill('friend@example.test');
  await invite.getByRole('button', { name: 'Create invitation', exact: true }).click();
  await invite.getByLabel('Invitation link or token', { exact: true }).waitFor();
  assert.equal(await invite.getByLabel('Invitation link or token', { exact: true }).inputValue(), 'https://fixture.example.test/join#private-fixture-link');
  await page.screenshot({ path: directory + '/web-circle-invite.png', fullPage: true });
  await invite.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('region', { name: 'Circle settings', exact: true });
  await settings.getByLabel('New circle name', { exact: true }).fill('Renamed circle');
  const renaming = page.waitForResponse(response => response.request().method() === 'PATCH');
  await settings.getByRole('button', { name: 'Rename circle', exact: true }).click();
  await renaming;
  await settings.getByRole('button', { name: 'Back to members', exact: true }).click();
  await page.getByRole('heading', { name: 'Renamed circle', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Remove Fixture peer', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm remove member', exact: true }).click();
  await page.getByRole('button', { name: 'Remove Fixture peer', exact: true }).waitFor({ state: 'detached' });
  assert.equal(membershipWrites.length, 1);
  await page.screenshot({ path: directory + '/web-circle-members.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: directory + '/narrow-circle-members.png', fullPage: true });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('button', { name: 'All circles', exact: true }).click();
  await page.locator('.all-circles-heading').getByRole('button', { name: 'New circle', exact: true }).click();
  await page.getByText('Invite people from an email roster', { exact: true }).click();
  await page.getByLabel('Roster title', { exact: true }).fill('Roster circle');
  await page.getByLabel('Roster emails (comma separated)', { exact: true }).fill('friend@example.test');
  await page.getByRole('button', { name: 'Preview roster', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm roster group', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await page.getByText(/private-roster-link/).waitFor();
  assert.equal(await page.getByText(/private-roster-link/).count(), 1);
  await page.getByRole('tab', { name: 'Members', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Delete circle', exact: true }).click();
  assert.equal(deletedCircles.length, 0);
  await page.getByRole('button', { name: 'Confirm delete circle', exact: true }).click();
  await page.getByRole('heading', { name: 'Your circles', exact: true }).waitFor();
  assert.deepEqual(deletedCircles, ['/v1/groups/roster-circle']);
  await page.goto(fixture + '?today');
  await page.getByRole('heading', { name: 'Sunset at Chapora Fort' }).waitFor();
  await page.getByRole('button', { name: 'Going', exact: true }).click();
  await page.getByText('Answer saved.', { exact: true }).waitFor();
  assert.deepEqual(answer, { choice: 'yes' });
  await page.screenshot({ path: directory + '/web-today-money.png', fullPage: true });
  await page.getByText('Fixture recent chat', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  await page.getByLabel('Expense name').fill('Draft retained');
  await page.getByRole('button', { name: 'Back to money' }).click();
  await page.getByRole('button', { name: 'Add expense', exact: true }).click();
  assert.equal(await page.getByLabel('Expense name').inputValue(), 'Draft retained');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Switch circle' }).click();
  await page.getByRole('heading', { name: 'Tomorrow’s walk' }).waitFor();
  eventFailure = true;
  await page.reload();
  await page.getByRole('alert').waitFor();
  eventFailure = false;
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await page.getByRole('heading', { name: 'Sunset at Chapora Fort' }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: directory + '/narrow-today.png', fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.goto(fixture);
  await page.getByRole('heading', { name: 'Sign in', exact: true }).waitFor();
  await page.screenshot({ path: directory + '/narrow-sign-in.png', fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  blockMode = true;
  await page.goto(fixture + '?blocked');
  await page.getByRole('button', { name: 'Unblock person 1', exact: true }).waitFor();
  blockFailure = true;
  await page.getByRole('button', { name: 'Unblock person 1', exact: true }).click();
  await page.getByText('Could not unblock this person. Try again.', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Unblock person 1', exact: true }).count(), 1);
  blockFailure = false;
  await page.getByRole('button', { name: 'Unblock person 1', exact: true }).click();
  await page.getByText('No blocked people.', { exact: true }).waitFor();
  await page.goto(fixture + '?account');
  await page.getByLabel('Display name', { exact: true }).fill('Updated fixture');
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  await page.getByText('Profile saved.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Terms', exact: true }).click();
  await page.getByRole('heading', { name: 'Terms and privacy', exact: true }).waitFor();
  await page.getByRole('heading', { name: 'Children', exact: true }).waitFor();
  await page.evaluate(() => { Object.defineProperty(navigator, 'onLine', { configurable: true, value: false }); dispatchEvent(new Event('offline')); });
  await page.getByText('You’re offline', { exact: true }).waitFor();
  await page.getByText(/Messages do not send automatically/).waitFor();
  await page.screenshot({ path: directory + '/account-terms-offline.png', fullPage: true });
  await page.evaluate(() => { Object.defineProperty(navigator, 'onLine', { configurable: true, value: true }); dispatchEvent(new Event('online')); });
  assert.equal(await page.getByText('You’re offline', { exact: true }).count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS: code validation/error privacy, registration transition/payload, parent request/wait/cancel, circle load retry/listing/create/draft retention/dialog focus/invite acceptance/owner approvals/rename/confirmed removal/deletion/retained roster links, RSVP, money draft retention, circle switching, retry, blocked-list failure/retry/unblock, desktop/narrow layout and no page errors (fixture API only).');
} finally {
  await browser.close();
}
