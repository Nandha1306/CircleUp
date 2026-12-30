import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { readFileSync } from 'node:fs';
import { webhookRelay } from '../scripts/local/webhook-relay.js';
import { liveKit, liveKitConfig } from '../services/calls/src/livekit.js';
import { completeEnvironment } from './helpers/a05-complete.js';

describe.skipIf(process.env.CALLS_WEB_TEST !== '1')('Calls web screen with real services', { timeout: 120_000 }, () => {
  let env: Awaited<ReturnType<typeof completeEnvironment>>;
  let vite: ViteDevServer;
  let browser: Browser;

  beforeAll(async () => {
    env = await completeEnvironment();
    if (!env.callsUrl) throw new Error('Set CALLS_TEST_URL and the LIVEKIT_* variables');

    const plainFetch = globalThis.fetch;
    // Services use TLS with the test CA; the local LiveKit server is plain HTTP.
    vi.stubGlobal('fetch', ((input, init) =>
      String(input).startsWith('http:') ? plainFetch(input, init) : env.trustedFetch(input, init)) as typeof fetch);

    for (const [key, value] of Object.entries({
      VITE_IDENTITY_ORIGIN: env.urls.identity,
      VITE_GROUPS_ORIGIN: env.urls.groups,
      VITE_LOCATION_ORIGIN: env.urls.location,
      VITE_CALLS_ORIGIN: env.callsUrl,
      VITE_REALTIME_ORIGIN: env.urls.realtime,
      VITE_REALTIME_SOCKET: env.urls.realtime.replace('https:', 'wss:') + '/v1/realtime/socket',
      CIRCLEUP_GATEWAY_CA_FILE: process.env.CIRCLEUP_LOCAL_TLS_DIR + '/ca.pem',
    })) vi.stubEnv(key, value);

    vite = await createServer({
      root: 'apps/web',
      mode: 'member',
      server: { host: '127.0.0.1', port: env.frontendPort, strictPort: true },
    });
    await vite.listen();
    browser = await chromium.launch({
      channel: process.env.A05_BROWSER_CHANNEL || (process.platform === 'win32' ? 'chrome' : undefined),
      args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await vite?.close();
    await env?.close();
    vi.unstubAllGlobals();
  }, 30_000);

  /** Sign an existing account in through the real screen and open its circle. */
  async function open(context: BrowserContext, email: string): Promise<Page> {
    // Record peer connections and local tracks so the test can inspect real media.
    await context.addInitScript(() => {
      const state = window as unknown as { peers: RTCPeerConnection[]; tracks: MediaStreamTrack[] };
      state.peers = [];
      state.tracks = [];
      window.RTCPeerConnection = class extends window.RTCPeerConnection {
        constructor(configuration?: RTCConfiguration) {
          super(configuration);
          state.peers.push(this);
        }
      };
      const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async constraints => {
        const stream = await capture(constraints);
        state.tracks.push(...stream.getTracks());
        return stream;
      };
    });
    const page = await context.newPage();
    await signIn(page, email);
    await page.getByRole('button', { name: 'My circles', exact: true }).click();
    await page.getByRole('button', { name: 'Call circle', exact: true }).click();
    await page.getByRole('button', { name: 'Start call', exact: true }).click();
    await page.getByText('Live updates connected', { exact: true }).waitFor();

    return page;
  }

  /** Sign in with a fresh email code. */
  async function signIn(page: Page, email: string): Promise<void> {
    await env.identityPool.query('DELETE FROM identity.email_challenges WHERE email=$1', [email]);
    page.setDefaultTimeout(20_000);
    await page.goto(env.webOrigin);
    await page.getByLabel('Email', { exact: true }).fill(email);
    const sent = env.mailbox.read(email).length;
    await page.getByRole('button', { name: 'Request code', exact: true }).click();
    await vi.waitFor(() => expect(env.mailbox.read(email).length).toBeGreaterThan(sent));
    await page.getByLabel('Verification code').fill(env.mailbox.read(email).at(-1)!.code);
    await page.getByRole('button', { name: 'Verify and sign in' }).click();
    await page.getByRole('button', { name: 'My circles', exact: true }).waitFor();
  }

  /** Add up the audio bytes this page has received from others. */
  const audioBytes = (page: Page) =>
    page.evaluate(async () => {
      let total = 0;

      for (const peer of (window as unknown as { peers: RTCPeerConnection[] }).peers) {
        (await peer.getStats()).forEach(report => {
          if (report.type === 'inbound-rtp' && report.kind === 'audio') total += report.bytesReceived;
        });
      }

      return total;
    });

  it('connects two members, carries audio, mutes, leaves and ends; refuses an outsider', async () => {
    const emails = [0, 1, 2].map(() => randomUUID() + '@example.test');
    const [owner, guest, third] = [
      await env.nativeLogin(emails[0], { displayName: 'Circle owner' }),
      await env.nativeLogin(emails[1]),
      await env.nativeLogin(emails[2]),
    ];
    const outsider = await env.nativeLogin();
    const group = (await env.api(owner, env.urls.groups, '/v1/groups', 'POST', { name: 'Call circle' })).body;

    // Calls need the Groups minimum size, so a third member joins without a browser.
    for (const member of [guest, third]) {
      const invite = await env.api(owner, env.urls.groups, `/v1/groups/${group.id}/invites`, 'POST',
        { channel: 'email', email: member.identity!.email });
      expect((await env.api(member, env.urls.groups, '/v1/groups/invites/response', 'POST',
        { decision: 'accept' }, invite.body.link)).status).toBe(204);
    }

    const options = { ignoreHTTPSErrors: true, permissions: ['camera', 'microphone'] };
    const first = await open(await browser.newContext(options), emails[0]);
    const second = await open(await browser.newContext(options), emails[1]);
    const people = (page: Page) => page.getByRole('list', { name: 'People in the call' }).getByRole('listitem');

    await first.getByRole('button', { name: 'Start video call' }).click();
    await second.getByText('Incoming call', { exact: true }).waitFor();
    await second.getByRole('button', { name: 'Join', exact: true }).click();
    await vi.waitFor(async () => {
      expect(await people(first).count()).toBe(2);
      expect(await people(second).count()).toBe(2);
    }, { timeout: 30_000 });
    await second.locator('video[aria-label="Video of Circle owner"]').waitFor();

    for (const page of [first, second]) {
      const before = await audioBytes(page);
      await vi.waitFor(async () => expect(await audioBytes(page)).toBeGreaterThan(before), { timeout: 15_000 });
    }

    await first.getByRole('button', { name: 'Mute microphone' }).click();
    await second.locator('.call-tile[data-mic="off"]').waitFor();

    const path = `/v1/groups/${group.id}/calls`;
    const active = await env.api(owner, env.callsUrl!, path + '/active');
    expect(active.body.status).toBe('active');
    expect((await env.api(outsider, env.callsUrl!, path + '/active')).status).toBe(403);
    expect((await env.api(outsider, env.callsUrl!, `${path}/${active.body.id}/join`, 'POST')).status).toBe(403);

    await second.getByRole('button', { name: 'Leave call' }).click();
    await vi.waitFor(async () => expect(await people(first).count()).toBe(1), { timeout: 15_000 });
    await second.getByRole('button', { name: 'Join', exact: true }).click();
    await vi.waitFor(async () => expect(await people(first).count()).toBe(2), { timeout: 30_000 });

    const ringingBar = second.getByRole('region', { name: 'Incoming calls' });
    // Keeping on talking must leave the call as it was.
    await first.getByRole('button', { name: 'End for everyone' }).click();
    await first.getByRole('button', { name: 'Keep talking' }).click();
    expect((await env.api(owner, env.callsUrl!, path + '/active')).body.status).toBe('active');
    expect(await people(first).count()).toBe(2);

    await first.getByRole('button', { name: 'End for everyone' }).click();
    await first.getByRole('button', { name: 'End call', exact: true }).click();
    await second.getByRole('alert').filter({ hasText: 'The call ended.' }).waitFor();

    for (const page of [first, second]) {
      await page.getByRole('button', { name: 'Start audio call' }).waitFor();
      const left = await page.evaluate(() => ({
        live: (window as unknown as { tracks: MediaStreamTrack[] }).tracks.filter(track => track.readyState === 'live').length,
        stored: JSON.stringify([{ ...localStorage }, { ...sessionStorage }]) + location.href,
      }));
      expect(left.live).toBe(0);
      expect(left.stored).not.toContain('eyJ');
    }

    // The bar rings on any page. Declining quiets every tab of that person.
    const otherTab = await second.context().newPage();

    // This context already has the guest's session cookie, so the new tab restores it.
    await otherTab.goto(env.webOrigin);
    await otherTab.getByRole('button', { name: 'My circles', exact: true }).waitFor();

    await second.getByRole('button', { name: 'Notifications', exact: true }).click();
    await first.getByRole('button', { name: 'Start audio call' }).click();
    await ringingBar.getByText('Call circle is starting an audio call').waitFor();
    const otherBar = otherTab.getByRole('region', { name: 'Incoming calls' });
    await otherBar.getByRole('button', { name: 'Decline' }).click();
    await vi.waitFor(async () => expect(await ringingBar.getByRole('button').count()).toBe(0), { timeout: 15_000 });
    await first.getByText('1 person declined.').waitFor();
    await first.getByRole('button', { name: 'Leave call' }).click();

    // Answering opens the circle and joins in one press.
    await first.getByRole('button', { name: 'Start audio call' }).click();
    await ringingBar.getByRole('button', { name: 'Answer' }).click();
    await vi.waitFor(async () => expect(await people(second).count()).toBe(2), { timeout: 30_000 });
    await vi.waitFor(async () => expect(await otherBar.getByRole('button').count()).toBe(0), { timeout: 15_000 });
    await first.getByRole('button', { name: 'End for everyone' }).click();
    await first.getByRole('button', { name: 'End call', exact: true }).click();
    await second.getByRole('alert').filter({ hasText: 'The call ended.' }).waitFor();

    // A one-to-one call rings only the chosen person and stays hidden from the rest of the circle.
    await first.getByLabel('Call one person').selectOption(guest.identity!.userId);
    await first.getByRole('button', { name: 'Audio call', exact: true }).click();
    await ringingBar.getByText('a member is calling only you (audio)').waitFor();
    expect((await env.api(third, env.callsUrl!, path + '/active')).status).toBe(404);
    expect((await env.api(third, env.callsUrl!, path, 'POST', { mode: 'audio' })).body.code).toBe('CIRCLE_BUSY');
    await ringingBar.getByRole('button', { name: 'Answer' }).click();
    await vi.waitFor(async () => expect(await people(first).count()).toBe(2), { timeout: 30_000 });

    for (const page of [first, second]) {
      const before = await audioBytes(page);
      await vi.waitFor(async () => expect(await audioBytes(page)).toBeGreaterThan(before), { timeout: 15_000 });
      expect(await page.getByRole('button', { name: 'End for everyone' }).count()).toBe(0);
    }

    // Hanging up on one side ends the call for the other side too.
    await second.getByRole('button', { name: 'Hang up' }).click();
    await first.getByRole('alert').filter({ hasText: 'The call ended.' }).waitFor();

    // The rest needs a LiveKit server that sends its messages to this port.
    const port = Number(process.env.CALLS_WEBHOOK_PORT);
    if (!port) return;

    const relay = webhookRelay(port, () => env.callsUrl!, readFileSync(process.env.CIRCLEUP_LOCAL_TLS_DIR + '/ca.pem'));

    try {
      await first.getByRole('button', { name: 'Start audio call' }).click();
      await ringingBar.getByRole('button', { name: 'Answer' }).click();
      await vi.waitFor(async () => expect(await people(first).count()).toBe(2), { timeout: 30_000 });

      // The tab closes but its own leave request is lost: LiveKit's message replaces it.
      await second.route('**/participation', route => route.abort());
      await second.close({ runBeforeUnload: false });
      const closed = Date.now();
      await vi.waitFor(async () =>
        expect((await env.api(guest, env.callsUrl!, path + '/active')).body.response).toBe('left'),
      { timeout: 40_000, interval: 500 });
      expect(Date.now() - closed).toBeLessThan(22_000);

      // Without its room the call is over at once, long before the 30 second limit.
      const { body: live } = await env.api(owner, env.callsUrl!, path + '/active');
      await liveKit(liveKitConfig()).deleteRoom(live.id);
      await vi.waitFor(async () =>
        expect((await env.api(owner, env.callsUrl!, path + '/active')).status).toBe(404),
      { timeout: 5_000 });
    } finally {
      relay.close();
    }
  });
});
