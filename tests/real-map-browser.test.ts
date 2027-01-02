import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Agent } from 'node:https';
import type { Socket } from 'node:net';
import pg from 'pg';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startLocalProviders } from '../scripts/local/providers';
import { localGateway } from '../scripts/local/gateway';
import { emitMapFixturePoint, installMapGeolocation } from './helpers/map-geolocation';
import { createMapDiagnostics, mapDiagnosticPlugin } from './helpers/map-diagnostics';
import { createMapStopTrace } from './helpers/map-stop-trace';

/** Opt-in: real APIs/RPC/outbox/WSS and public map tiles; only users, OTP delivery and GPS are fixtures. */
describe.skipIf(process.env.REAL_MAP_BROWSER_TEST !== '1')('real map through APISIX', () => {
  let bootstrap: pg.Pool;
  let env: Awaited<ReturnType<typeof startLocalProviders>>;
  let gateway: ReturnType<typeof localGateway>;
  let vite: ViteDevServer;
  let browser: Browser;
  const sockets = new Set<Socket>();
  const databases: string[] = [];
  const mapDiagnostics = createMapDiagnostics();

  beforeAll(async () => {
    mkdirSync('.tmp', { recursive: true });

    if (!process.env.REAL_MAP_TEST_URL || !process.env.REAL_MAP_VALKEY_URL) {
      throw new Error(
        'Set disposable REAL_MAP_TEST_URL and REAL_MAP_VALKEY_URL before enabling this test.',
      );
    }

    const fixtureUrl = new URL(process.env.REAL_MAP_TEST_URL);

    if (
      !['127.0.0.1', 'localhost'].includes(fixtureUrl.hostname) ||
      fixtureUrl.pathname !== '/map_bootstrap'
    ) {
      throw new Error('Use the dedicated local map_bootstrap fixture database.');
    }

    bootstrap = new pg.Pool({ connectionString: fixtureUrl.href });

    for (const [area, variable] of [
      ['identity', 'IDENTITY_DATABASE_URL'],
      ['groups', 'GROUPS_TEST_URL'],
      ['location', 'LOCATION_TEST_URL'],
      ['realtime', 'REALTIME_DATABASE_URL'],
    ]) {
      // Owner migration guards require their real database names in this isolated container.
      const name = 'circleup_' + area;
      await bootstrap.query('CREATE DATABASE "' + name + '"');
      databases.push(name);
      const url = new URL(process.env.REAL_MAP_TEST_URL);
      url.pathname = '/' + name;
      vi.stubEnv(variable, url.href);
    }

    vi.stubEnv('EVENTS_VALKEY_URL', process.env.REAL_MAP_VALKEY_URL);
    vi.stubEnv('REALTIME_TICKETS_URL', process.env.REAL_MAP_VALKEY_URL + '/1');
    vi.stubEnv('REALTIME_REPLAY_URL', process.env.REAL_MAP_VALKEY_URL + '/2');
    vi.stubEnv('EVENTS_LOCAL_FIXTURE', '1');
    vi.stubEnv('REALTIME_LOCAL_FIXTURE', '1');
    vi.stubEnv('CIRCLEUP_LOCAL_MTLS', '1');
    vi.stubEnv('A06_GATEWAY_TEST', '1');
    env = await startLocalProviders();
    vi.stubGlobal('fetch', env.trustedFetch);
    gateway = localGateway(env.urls, env.tls, env.clientTls);

    await vi.waitFor(
      async () => {
        const response = await env.trustedFetch(gateway.origin + '/v1/auth/otp/request', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'map-ready@example.test' }),
        });

        expect(response.status).toBe(202);
      },
      { timeout: 30000, interval: 1000 },
    );

    for (const variable of ['VITE_IDENTITY_ORIGIN', 'VITE_GROUPS_ORIGIN', 'VITE_LOCATION_ORIGIN']) {
      vi.stubEnv(variable, '');
    }

    vi.stubEnv('VITE_REALTIME_ORIGIN', env.webOrigin);

    vi.stubEnv(
      'VITE_REALTIME_SOCKET',
      env.webOrigin.replace('https:', 'wss:') + '/v1/realtime/socket',
    );

    vite = await createServer({
      configFile: false,
      root: 'apps/web',
      mode: 'member',
      plugins: [mapDiagnosticPlugin()],
      server: {
        host: '127.0.0.1',
        port: env.frontendPort,
        strictPort: true,
        https: {
          key: readFileSync(env.tls + '/key.pem'),
          cert: readFileSync(env.tls + '/cert.pem'),
        },
        fs: { allow: [resolve('.')] },
        proxy: {
          '/v1': {
            target: gateway.origin,
            changeOrigin: true,
            ws: true,
            agent: new Agent({ ca: env.ca }),
          },
        },
      },
    });

    vite.httpServer?.on('connection', socket => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });

    await vite.listen();

    browser = await chromium.launch({
      channel: process.platform === 'win32' ? 'chrome' : undefined,
    });
  }, 120000);

  afterAll(async () => {
    const failures: unknown[] = [];

    try {
      console.info('Map cleanup: diagnostic snapshot');

      writeFileSync(
        '.tmp/map-loading-diagnostic.json',
        JSON.stringify(await mapDiagnostics.snapshot(), null, 2),
      );

      console.info('Map cleanup: diagnostic snapshot complete');
    } catch (error) {
      failures.push(error);
    }

    // As in release-member-integration, break owned proxy/WebSocket connections
    // before waiting for Chrome's network process to close.
    const cleanupSteps: [string, () => unknown][] = [
      ['gateway', () => gateway?.close()],
      [
        'proxy sockets',
        () => {
          sockets.forEach(socket => socket.destroy());
        },
      ],
      ['browser', () => browser?.close()],
      ['vite', () => vite?.close()],
      ['providers', () => env?.close()],
    ];

    for (const [step, close] of cleanupSteps) {
      console.info('Map cleanup: ' + step);

      try {
        await close();
      } catch (error) {
        failures.push(error);
      }
    }

    if (bootstrap) {
      for (const name of databases) {
        try {
          await bootstrap.query('DROP DATABASE "' + name + '"');
        } catch (error) {
          failures.push(error);
        }
      }

      await bootstrap.end();
    }

    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    if (failures.length) throw new AggregateError(failures, 'Real map fixture cleanup failed');
  }, 30000);

  async function login(page: Page, name: string) {
    const email = randomUUID() + '@example.test';
    await page.goto(env.webOrigin);
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByRole('button', { name: 'Send code', exact: true }).click();
    await vi.waitFor(() => expect(env.mailbox.read(email).length).toBeGreaterThan(0));
    await page.getByLabel('Verification code').fill(env.mailbox.read(email).at(-1)!.code);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByLabel('Display name').fill(name);
    await page.getByLabel('Date of birth (YYYY-MM-DD)').fill('2000-01-01');
    await page.getByRole('checkbox', { name: 'I accept the terms and privacy policy' }).check();
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await page.getByRole('button', { name: 'My circles', exact: true }).click();
  }

  it('requires consent, renders real tiles, relays movement and clears stopped/expired/revoked positions', async () => {
    const ownerContext = await browser.newContext({
      ignoreHTTPSErrors: true,
      permissions: ['geolocation'],
      geolocation: { latitude: 1.3521, longitude: 103.8198 },
    });

    const guestContext = await browser.newContext({ ignoreHTTPSErrors: true });
    // Playwright can emit transient code-2 errors after context.setGeolocation moves; this browser-only fixture
    // keeps permission and initial-position checks native while making later admitted movement deterministic.
    await installMapGeolocation(ownerContext);
    await installMapGeolocation(guestContext);
    const owner = await ownerContext.newPage();
    const guest = await guestContext.newPage();
    await mapDiagnostics.attach(owner, 'owner');
    await mapDiagnostics.attach(guest, 'guest');
    const stopTrace = createMapStopTrace();
    await stopTrace.attach(owner, 'owner');
    await stopTrace.attach(guest, 'guest');
    owner.setDefaultTimeout(20000);
    guest.setDefaultTimeout(20000);
    const errors: string[] = [];
    const reads: { viewer: string; status: number }[] = [];
    for (const page of [owner, guest])
      page.on('pageerror', error => errors.push(error.stack ?? error.message));

    for (const [viewer, page] of [
      ['owner', owner],
      ['guest', guest],
    ] as const) {
      page.on('response', response => {
        if (
          response.request().method() === 'GET' &&
          /\/location$/.test(new URL(response.url()).pathname)
        ) {
          reads.push({ viewer, status: response.status() });
        }
      });
    }

    let liveEvents = 0;

    guest.on('websocket', socket =>
      socket.on('framereceived', frame => {
        const event = JSON.parse(String(frame.payload));
        if (event.type === 'event' && event.kind === 'snapshot.changed') liveEvents++;
      }),
    );

    await login(owner, 'Map owner fixture');
    await login(guest, 'Map guest fixture');
    await owner.locator('.all-circles-heading').getByRole('button', { name: 'New circle', exact: true }).click();
    await owner.getByLabel('Group name', { exact: true }).fill('Real map fixture');

    const created = owner.waitForResponse(
      response => response.url().endsWith('/v1/groups') && response.request().method() === 'POST',
    );

    await owner.getByRole('button', { name: 'Create group', exact: true }).click();
    const group = await (await created).json();
    await owner.getByRole('tab', { name: 'Members', exact: true }).click();
    await owner.getByRole('button', { name: 'Invite', exact: true }).click();
    await owner.getByRole('button', { name: 'Create invitation', exact: true }).click();

    await vi.waitFor(async () =>
      expect(await owner.getByLabel('Invitation link or token').inputValue()).toContain('#'),
    );

    const firstInvite = await owner.getByLabel('Invitation link or token').inputValue();
    await guest.getByText('Join with a link', { exact: true }).click();
    await guest.getByLabel('Invitation link or token').fill(firstInvite);
    await guest.getByRole('button', { name: 'Accept', exact: true }).click();
    await guest.getByText('Joined group', { exact: true }).waitFor();
    await owner.getByRole('button', { name: 'Create invitation', exact: true }).click();

    await vi.waitFor(async () =>
      expect(await owner.getByLabel('Invitation link or token').inputValue()).not.toBe(firstInvite),
    );

    const third = await env.nativeLogin();
    const secondInvite = await owner.getByLabel('Invitation link or token').inputValue();

    expect(
      (
        await env.api(
          third,
          gateway.origin,
          '/v1/groups/invites/response',
          'POST',
          { decision: 'accept' },
          secondInvite,
        )
      ).status,
    ).toBe(204);

    await owner.getByRole('dialog', { name: 'Invite people' }).getByRole('button', { name: 'Close', exact: true }).click();
    // Joining by invitation reloads the circle list. Open the joined circle explicitly.
    await guest.getByRole('button', { name: 'Refresh', exact: true }).click();
    await guest.getByRole('button', { name: 'Real map fixture', exact: true }).click();
    await owner.getByRole('button', { name: 'Refresh', exact: true }).click();
    await owner.getByRole('tab', { name: 'Map', exact: true }).click();
    await guest.getByRole('tab', { name: 'Map', exact: true }).click();
    await owner.getByText('Live updates connected', { exact: true }).waitFor();
    await guest.getByText('Live updates connected', { exact: true }).waitFor();

    await owner
      .locator('section[aria-label="Group geographic map"][aria-busy="false"]')
      .waitFor({ timeout: 45000 });

    await guest
      .locator('section[aria-label="Group geographic map"][aria-busy="false"]')
      .waitFor({ timeout: 45000 });

    await owner.getByRole('button', { name: 'Share my real location', exact: true }).waitFor();

    await vi.waitFor(async () =>
      expect(
        await owner
          .getByRole('button', { name: 'Share my real location', exact: true })
          .isEnabled(),
      ).toBe(true),
    );

    expect((await env.locations.query('SELECT id FROM location_shares')).rowCount).toBe(0);
    await owner.getByRole('button', { name: 'Share my real location', exact: true }).click();
    await owner.getByRole('button', { name: 'Cancel location sharing', exact: true }).click();
    expect((await env.locations.query('SELECT id FROM location_shares')).rowCount).toBe(0);
    const guestShare = guest.getByRole('button', { name: 'Share my real location', exact: true });

    try {
      await vi.waitFor(async () => expect(await guestShare.isEnabled()).toBe(true), {
        timeout: 6000,
      });
    } catch (error) {
      const paragraphs = await guest.locator('p').allTextContents();
      const status = paragraphs.filter(text => /location|sharing|updates|cleared/i.test(text));

      writeFileSync(
        '.tmp/map-readiness-diagnostic.json',
        JSON.stringify({ reads, status, errors }, null, 2),
      );

      await guest.screenshot({
        path: '.tmp/map-guest-readiness.png',
        fullPage: true,
        mask: [guest.getByLabel('Invitation link or token')],
      });

      throw error;
    }

    await guestShare.click();
    await guest.getByRole('button', { name: 'Confirm real location sharing', exact: true }).click();
    await guest.getByText(/permission.*required/i).waitFor();
    expect((await env.locations.query('SELECT id FROM location_shares')).rowCount).toBe(0);
    expect((await env.locations.query('SELECT share FROM location_points')).rowCount).toBe(0);
    await guestContext.grantPermissions(['geolocation']);
    await guestContext.setGeolocation({ latitude: 1.3528, longitude: 103.8205 });

    for (const page of [owner, guest]) {
      await page.getByRole('button', { name: 'Share my real location', exact: true }).click();

      await page
        .getByRole('button', { name: 'Confirm real location sharing', exact: true })
        .click();

      await page.getByText('Location sharing is on.', { exact: true }).waitFor();
    }

    // Deliver fresh fixture fixes after admission; the controller rejects pre-consent timestamps.
    await emitMapFixturePoint(owner, { latitude: 1.3522, longitude: 103.8199 });
    await emitMapFixturePoint(guest, { latitude: 1.3529, longitude: 103.8206 });

    try {
      await vi.waitFor(
        async () => expect(await guest.locator('[data-group-marker]').count()).toBe(2),
        { timeout: 10000 },
      );
    } catch (error) {
      const counts = await env.locations.query(`SELECT
        (SELECT count(*)::int FROM location_points) AS points,
        (SELECT count(*)::int FROM location_shares WHERE NOT stopped) AS shares`);

      const snapshot = await env.api(third, gateway.origin, '/v1/groups/' + group.id + '/location');
      const statuses = {} as Record<string, unknown>;

      for (const [viewer, page] of [
        ['owner', owner],
        ['guest', guest],
      ] as const) {
        statuses[viewer] = {
          hidden: await page.evaluate(() => document.hidden),
          markers: await page.locator('[data-group-marker]').count(),
          paragraphs: (await page.locator('p').allTextContents()).filter(text =>
            /location|sharing|map|tiles|points|loading/i.test(text),
          ),
        };
      }

      writeFileSync(
        '.tmp/map-marker-diagnostic.json',
        JSON.stringify(
          {
            counts: counts.rows[0],
            reads,
            statuses,
            snapshotStatus: snapshot.status,
            snapshotShares: snapshot.body.shares?.map(
              (share: {
                latestPoint?: unknown;
                latestPointExpiresAt?: string;
                endsAt: string;
              }) => ({
                hasPoint: !!share.latestPoint,
                pointDeadline: share.latestPointExpiresAt,
                shareDeadline: share.endsAt,
              }),
            ),
            errors,
          },
          null,
          2,
        ),
      );

      await guest.screenshot({
        path: '.tmp/map-guest-markers.png',
        fullPage: true,
        mask: [guest.getByLabel('Invitation link or token')],
      });

      throw error;
    }

    await owner.getByRole('button', { name: 'Fit group on map', exact: true }).click();
    await guest.getByRole('button', { name: 'Fit group on map', exact: true }).click();

    await owner
      .locator('section[aria-label="Group geographic map"][data-map-tiles-ready="true"]')
      .waitFor({ timeout: 45000 });

    await guest
      .locator('section[aria-label="Group geographic map"][data-map-tiles-ready="true"]')
      .waitFor({ timeout: 45000 });

    for (const page of [owner, guest]) {
      const map = page.locator('section[aria-label="Group geographic map"]');
      expect((await map.boundingBox())!.width).toBeGreaterThan(0);
      expect((await map.locator('canvas').boundingBox())!.width).toBeGreaterThan(0);
    }
    await owner.screenshot({ path: '.tmp/real-map-desktop.png', fullPage: true });
    await owner.setViewportSize({ width: 390, height: 844 });
    const narrowMap = owner.locator('section[aria-label="Group geographic map"]');
    expect((await narrowMap.boundingBox())!.width).toBeGreaterThan(0);
    expect(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await owner.setViewportSize({ width: 1280, height: 720 });

    await owner
      .getByRole('link', { name: '© OpenStreetMap contributors', exact: true })
      .first()
      .waitFor();

    await vi.waitFor(() => expect(liveEvents).toBeGreaterThan(0));
    const eventCount = liveEvents;
    await guest.locator('[aria-label="Map owner fixture"][data-group-marker]').waitFor();
    await owner.locator('[aria-label="Map guest fixture"][data-group-marker]').waitFor();

    for (let elapsed = 30; elapsed <= 90; elapsed += 30) {
      await owner.waitForTimeout(30000);
      await emitMapFixturePoint(owner, { latitude: 1.3522, longitude: 103.8199 });
      await emitMapFixturePoint(guest, { latitude: 1.3529, longitude: 103.8206 });

      await vi.waitFor(
        async () => {
          expect(
            await guest.locator('[aria-label="Map owner fixture"][data-group-marker]').count(),
          ).toBe(1);

          expect(
            await owner.locator('[aria-label="Map guest fixture"][data-group-marker]').count(),
          ).toBe(1);
        },
        { timeout: 10000 },
      );

      expect(elapsed).toBeGreaterThanOrEqual(30);
    }

    await emitMapFixturePoint(owner, { latitude: 1.3531, longitude: 103.821 });

    await vi.waitFor(async () => {
      const { rows } = await env.locations.query('SELECT point FROM location_points');
      expect(rows.some(row => row.point.latitude === 1.3531)).toBe(true);
      expect(liveEvents).toBeGreaterThan(eventCount);
    });

    await owner.evaluate(() => {
      const banner = document.createElement('p');

      banner.textContent =
        'Browser acceptance fixture: simulated GPS positions, real services and public map tiles.';

      document.querySelector('main')?.prepend(banner);
    });

    await owner.screenshot({
      path: '.tmp/real-map-two-members.png',
      fullPage: true,
      mask: [owner.getByLabel('Invitation link or token')],
    });

    await owner.getByRole('button', { name: 'Pin my shared position', exact: true }).click();
    await guest.getByText('Pin · Shared position pin', { exact: true }).waitFor();
    await stopTrace.start(group.ownerId);

    try {
      await owner.getByRole('button', { name: 'Stop sharing', exact: true }).click();

      await vi.waitFor(async () =>
        expect((await env.locations.query('SELECT share FROM location_points')).rowCount).toBe(1),
      );

      await vi.waitFor(async () =>
        expect(await guest.locator('[data-group-marker]').count()).toBe(2),
      );

      await vi.waitFor(async () =>
        expect(
          await guest.locator('[aria-label="Map owner fixture"][data-group-marker]').count(),
        ).toBe(0),
      );
    } finally {
      writeFileSync(
        '.tmp/cu116-stop-trace.json',
        JSON.stringify(await stopTrace.snapshot(), null, 2),
      );
    }

    await guest.getByText('Pin · Shared position pin', { exact: true }).waitFor();

    await env.locations.query(
      "UPDATE location_points SET expires=clock_timestamp()-interval '1 second'",
    );

    await vi.waitFor(async () =>
      expect(await guest.locator('[data-group-marker]').count()).toBe(1),
    );

    const members = (await env.api(third, gateway.origin, '/v1/groups/' + group.id + '/members'))
      .body.items;

    const guestId = members.find(
      (member: { userId: string }) =>
        member.userId !== group.ownerId && member.userId !== third.identity!.userId,
    ).userId;

    const remove = owner.waitForResponse(
      response =>
        response.request().method() === 'DELETE' && response.url().endsWith('/members/' + guestId),
    );

    await owner.getByRole('tab', { name: 'Members', exact: true }).click();
    await owner
      .getByRole('button', {
        name: 'Remove Map guest fixture',
        exact: true,
      })
      .click();
    await owner.getByRole('dialog', { name: 'Confirm membership action' })
      .getByRole('button', { name: 'Confirm remove member', exact: true }).click();

    expect((await remove).status()).toBe(204);

    await vi.waitFor(async () =>
      expect(await guest.locator('[data-group-marker]').count()).toBe(0),
    );

    expect(errors).toEqual([]);
    await ownerContext.close();
    await guestContext.close();
  }, 180000);
});
