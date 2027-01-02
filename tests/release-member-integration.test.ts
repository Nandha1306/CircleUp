import { LoginController } from '../apps/mobile/features/auth/controller';
import { createMobileApi } from '../apps/mobile/features/auth/api';
import { controllerMemberSession } from '../apps/mobile/features/shell/member-session';
import { createServer, type ViteDevServer } from 'vite';
import { chromium, type Browser } from 'playwright-core';
import { Agent } from 'node:https';
import type { Socket } from 'node:net';
import { releaseGateway } from './helpers/release-gateway';
import { TOTP, Secret } from 'otpauth';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import pg from 'pg';
import sharp from 'sharp';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { WebSocket } from 'ws';
import { completeEnvironment } from './helpers/a05-complete';
import { createService } from '../packages/server';
import { register as mediaRoutes } from '../services/media/src/routes';
import { register as notificationRoutes } from '../services/notifications/src/routes';
import { memberAccess } from '../services/media/src/member-access';
import { GrpcMembership } from '../services/media/src/membership-grpc';
import { ReservationStore } from '../services/media/src/reservations';
import { PolicyStore } from '../services/media/src/policies';
import { UploadStore } from '../services/media/src/uploads';
import { AlbumStore } from '../services/media/src/albums';
import { FilePrivateObjects } from '../services/media/src/objects';
import { ImageWorker } from '../services/media/src/image-worker';
import { OutboxDispatcher } from '../services/media/src/outbox';
import { EventStream } from '../packages/events/stream';
import { createWebClient } from '../packages/realtime-client/web';
import { createNativeClient } from '../packages/realtime-client/native';
import type { RealtimeClient, SocketTransport } from '../packages/realtime-client/client';

// Real Identity credentials and Groups RPC; email delivery and object storage are local fixtures.
describe.skipIf(process.env.RELEASE_MEMBER_TEST !== '1')('release member integration', () => {
  let env: Awaited<ReturnType<typeof completeEnvironment>>;
  let pool: pg.Pool;
  let notificationPool: pg.Pool;
  let media: FastifyInstance;
  let notifications: FastifyInstance;
  let peer: GrpcMembership;
  let worker: ImageWorker;
  let gateway: ReturnType<typeof releaseGateway> | undefined;
  let vite: ViteDevServer | undefined;
  let browser: Browser | undefined;
  const frontendSockets = new Set<Socket>();

  async function request(
    app: FastifyInstance,
    options: {
      url: string;
      method?: 'POST' | 'PUT';
      headers?: Record<string, string>;
      payload?: object | Buffer;
    },
  ) {
    if (!gateway) return app.inject(options);
    const binary = Buffer.isBuffer(options.payload);

    const response = await env.trustedFetch(gateway.origin + options.url, {
      method: options.method ?? 'GET',
      headers: {
        ...(options.payload && !binary ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
      body: options.payload
        ? binary
          ? (options.payload as unknown as BodyInit)
          : JSON.stringify(options.payload)
        : undefined,
    });

    const bytes = Buffer.from(await response.arrayBuffer());
    return {
      statusCode: response.status,
      body: bytes.toString(),
      rawPayload: bytes,
      headers: Object.fromEntries(response.headers),
      json: () => JSON.parse(bytes.toString()),
    };
  }

  beforeAll(async () => {
    if (process.env.RELEASE_GATEWAY_TEST === '1') vi.stubEnv('CIRCLEUP_LOCAL_MTLS', '1');
    env = await completeEnvironment();
    vi.stubGlobal('fetch', env.trustedFetch);
    pool = new pg.Pool({ connectionString: process.env.MEDIA_TEST_URL });
    await pool.query('CREATE SCHEMA IF NOT EXISTS media');

    await pool.query(
      'CREATE TABLE IF NOT EXISTS media.integration_migrations(name text PRIMARY KEY)',
    );

    for (const file of readdirSync('services/media/migrations')
      .filter(file => file.endsWith('.sql'))
      .sort()) {
      const client = await pool.connect();

      try {
        await client.query('BEGIN');

        if (
          !(await client.query('SELECT 1 FROM media.integration_migrations WHERE name=$1', [file]))
            .rowCount
        ) {
          await client.query(readFileSync('services/media/migrations/' + file, 'utf8'));
          await client.query('INSERT INTO media.integration_migrations(name) VALUES($1)', [file]);
        }

        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }

    peer = new GrpcMembership({
      address: 'localhost:' + env.membershipPort,
      caPath: join(env.memberTls, 'ca.pem'),
      certPath: join(env.memberTls, 'cert.pem'),
      keyPath: join(env.memberTls, 'key.pem'),
    });

    await peer.ready();
    const objects = new FilePrivateObjects(mkdtempSync(join(tmpdir(), 'release-media-')));
    worker = new ImageWorker(pool, objects);

    media = createService('media', app =>
      mediaRoutes(app, {
        store: new ReservationStore(pool),
        policies: new PolicyStore(pool),
        uploads: new UploadStore(pool, objects),
        albums: new AlbumStore(pool, objects),
        access: memberAccess(peer),
      }),
    );

    await media.ready();
    notificationPool = new pg.Pool({ connectionString: process.env.NOTIFICATIONS_TEST_URL });

    for (const file of readdirSync('services/notifications/migrations')
      .filter(file => file.endsWith('.sql'))
      .sort()) {
      await notificationPool.query(
        readFileSync('services/notifications/migrations/' + file, 'utf8'),
      );
    }

    vi.stubEnv('DATABASE_URL', process.env.NOTIFICATIONS_TEST_URL!);
    notifications = createService('notifications', notificationRoutes);
    await notifications.ready();

    if (process.env.RELEASE_GATEWAY_TEST === '1') {
      const address = async (app: FastifyInstance) =>
        (await app.listen({ host: env.fixtureHost, port: 0 }))
          .replace('http:', 'https:')
          .replace('0.0.0.0', '127.0.0.1');

      gateway = releaseGateway(
        { ...env.urls, media: await address(media), notifications: await address(notifications) },
        env.tls,
        env.clientTls,
      );

      await vi.waitFor(
        async () => {
          const response = await env.trustedFetch(gateway!.origin + '/v1/auth/otp/request', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'ready@example.test' }),
          });

          expect(response.status).toBe(202);
        },
        { timeout: 30_000, interval: 500 },
      );
    }
  }, 60_000);

  afterAll(async () => {
    const trace = (step: string) => {
      if (process.env.A05_DEBUG_CLOSE === '1') console.info('Release cleanup: ' + step);
    };

    // Close the owned proxy network before waiting for Chrome's network process to exit.
    trace('gateway');
    gateway?.close();
    // Upgraded proxy connections are not closed by Node's ordinary HTTP shutdown.
    for (const socket of frontendSockets) socket.destroy();
    trace('browser');
    await browser?.close();
    trace('vite');
    await vite?.close();
    trace('feature HTTP');
    await Promise.all([notifications?.close(), media?.close()]);
    trace('membership peer');
    peer?.close();
    trace('notification pool');
    await notificationPool?.end();
    trace('media pool');
    await pool?.end();
    trace('providers');
    await env?.close();
    trace('complete');
    vi.unstubAllGlobals();
  }, 30_000);

  it('uses one real account for group creation, upload, processing, download and inbox', async () => {
    const owner = await env.nativeLogin();
    const outsider = await env.nativeLogin();
    const secret = new Secret({ size: 20 });

    writeFileSync(
      env.adminGrantsFile,
      JSON.stringify([
        {
          accountId: owner.identity!.userId,
          secret: secret.base32,
          grants: [{ domain: 'media', type: 'global' }],
        },
      ]),
    );

    const elevation = await env.trustedFetch(env.urls.identity + '/v1/auth/admin/session', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + (await owner.access()),
        'X-CircleUp-Client': 'mobile',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ code: new TOTP({ secret }).generate() }),
    });

    expect(elevation.status).toBe(200);

    const adminHeaders = {
      authorization: 'Bearer ' + (await elevation.json()).accessToken,
      'idempotency-key': randomUUID(),
    };

    const policyPath = '/v1/admin/policies/media';

    const policy = await request(media, {
      url: policyPath + '?scopeType=global',
      headers: adminHeaders,
    });

    expect(policy.statusCode, policy.body).toBe(200);

    const enabled = await request(media, {
      method: 'PUT',
      url: policyPath,
      headers: adminHeaders,
      payload: {
        scope: { type: 'global' },
        expectedVersion: policy.json().version,
        values: { ...policy.json().values, enabled: true },
        reason: 'Disposable integration acceptance',
      },
    });

    expect(enabled.statusCode, enabled.body).toBe(200);

    const reloaded = await request(media, {
      url: policyPath + '?scopeType=global',
      headers: adminHeaders,
    });

    expect(
      (
        await request(media, {
          url: policyPath + '?scopeType=global',
          headers: {
            ...adminHeaders,
            'if-none-match': String(reloaded.headers.etag),
          },
        })
      ).statusCode,
    ).toBe(304);

    const revised = await request(media, {
      method: 'PUT',
      url: policyPath,
      headers: { ...adminHeaders, 'idempotency-key': randomUUID() },
      payload: {
        scope: { type: 'global' },
        expectedVersion: enabled.json().version,
        values: enabled.json().values,
        reason: 'Media history acceptance',
      },
    });

    expect(revised.statusCode, revised.body).toBe(200);

    expect(
      (
        await request(media, {
          method: 'PUT',
          url: policyPath,
          headers: {
            ...adminHeaders,
            'idempotency-key': randomUUID(),
            'if-match': '"' + enabled.json().version + '"',
          },
          payload: {
            scope: { type: 'global' },
            expectedVersion: enabled.json().version,
            values: enabled.json().values,
            reason: 'Stale policy acceptance',
          },
        })
      ).statusCode,
    ).toBe(412);

    const audit = await request(media, {
      url: policyPath + '/history?scopeType=global',
      headers: adminHeaders,
    });

    expect(audit.statusCode, audit.body).toBe(200);

    expect(
      audit
        .json()
        .items.some((entry: { version: number }) => 'v' + entry.version === enabled.json().version),
    ).toBe(true);

    const restore = await request(media, {
      method: 'POST',
      url: policyPath + '/rollback',
      headers: { ...adminHeaders, 'idempotency-key': randomUUID() },
      payload: {
        scope: { type: 'global' },
        version: enabled.json().version,
        expectedVersion: revised.json().version,
        reason: 'Media restore acceptance',
      },
    });

    expect(restore.statusCode, restore.body).toBe(200);
    expect(restore.json().values).toEqual(enabled.json().values);

    const created = await env.api(owner, env.urls.groups, '/v1/groups', 'POST', {
      name: 'Integrated circle',
    });

    expect(created.status).toBe(201);
    const group = created.body.id;

    for (let count = 0; count < 2; count++) {
      const participant = await env.nativeLogin();

      const invite = await env.api(owner, env.urls.groups, `/v1/groups/${group}/invites`, 'POST', {
        channel: 'email',
        email: participant.identity!.email,
      });

      expect(
        (
          await env.api(
            participant,
            env.urls.groups,
            '/v1/groups/invites/response',
            'POST',
            { decision: 'accept' },
            invite.body.link,
          )
        ).status,
      ).toBe(204);
    }

    const headers = {
      authorization: 'Bearer ' + (await owner.access()),
      'idempotency-key': randomUUID(),
    };

    const base = `/v1/groups/${group}/photos`;

    const bytes = await sharp({
      create: { width: 8, height: 8, channels: 3, background: '#d8c7ad' },
    })
      .png()
      .toBuffer();

    const reserved = await request(media, {
      method: 'POST',
      url: base,
      headers,
      payload: { contentType: 'image/png', bytes: bytes.length, caption: 'Integration image' },
    });

    expect(reserved.statusCode, reserved.body).toBe(201);
    const grant = reserved.json();

    const upload = await request(media, {
      method: 'PUT',
      url: `${base}/${grant.photoId}/upload`,
      headers: { ...headers, 'content-type': 'image/png', 'upload-token': grant.uploadToken },
      payload: bytes,
    });

    expect(upload.statusCode, upload.body).toBe(204);

    const completed = await request(media, {
      method: 'POST',
      url: `${base}/${grant.photoId}/complete`,
      headers,
    });

    expect(completed.statusCode, completed.body).toBe(202);

    await worker.process({
      id: randomUUID(),
      requestId: randomUUID(),
      data: { groupId: group, photoId: grant.photoId },
    });

    const download = await request(media, {
      url: `${base}/${grant.photoId}/content?variant=download`,
      headers,
    });

    expect(download.statusCode, download.body).toBe(200);
    expect((await sharp(download.rawPayload).metadata()).format).toBe('webp');

    expect(
      (
        await request(media, {
          url: base,
          headers: { authorization: 'Bearer ' + (await outsider.access()) },
        })
      ).statusCode,
    ).toBe(404);

    expect((await request(media, { url: base })).statusCode).toBe(401);
    const metadata = await request(media, { url: base, headers });

    expect(
      (
        await request(media, {
          url: base,
          headers: {
            ...headers,
            'if-none-match': String(metadata.headers.etag),
          },
        })
      ).statusCode,
    ).toBe(304);

    const bus = new EventStream(process.env.EVENTS_VALKEY_URL!, 'media.events');
    const feeds: RealtimeClient[] = [];
    const applies = [vi.fn(), vi.fn()];

    try {
      await bus.ready();

      const dispatcher = new OutboxDispatcher(pool, {
        ready: () => bus.ready(),
        publish: async event => {
          await bus.publish(JSON.stringify(event));
        },
      });

      const rtOrigin = gateway?.origin ?? env.urls.realtime;

      for (const [index, platform] of (['web', 'mobile'] as const).entries()) {
        const make = platform === 'web' ? createWebClient : createNativeClient;

        const feed = make({
          actorKey: owner.identity!.userId,
          apiOrigin: rtOrigin,
          socketUrl: rtOrigin.replace('https:', 'wss:') + '/v1/realtime/socket',
          token: () => owner.access(),
          fetch: (url, init) =>
            env.trustedFetch(String(url), {
              ...init,
              headers: {
                ...init?.headers,
                ...(platform === 'web' ? { Origin: env.webOrigin } : {}),
              },
            }),
          socket: url => new WebSocket(url, { ca: env.ca }) as unknown as SocketTransport,
          snapshot: async () => {
            const page = await request(media, { url: base, headers });
            if (page.statusCode === 403) return { enabled: false, items: [] };
            if (page.statusCode !== 200)
              throw Object.assign(new Error('Album denied'), { status: page.statusCode });
            return { enabled: true, items: page.json().items };
          },
          apply: (_group, value) => applies[index](value),
          clear: () => applies[index]({ enabled: false, items: [] }),
        });

        feeds.push(feed);
        feed.subscribe(group);
        feed.connect();
      }

      await vi.waitFor(
        () =>
          applies.forEach(apply =>
            expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true })),
          ),
        { timeout: 10_000 },
      );

      let version = restore.json().version;

      for (const enabled of [false, true]) {
        const edited = await request(media, {
          method: 'PUT',
          url: policyPath,
          headers: { ...adminHeaders, 'idempotency-key': randomUUID() },
          payload: {
            scope: { type: 'global' },
            expectedVersion: version,
            values: { ...restore.json().values, enabled },
            reason: 'Live Media toggle acceptance',
          },
        });

        expect(edited.statusCode, edited.body).toBe(200);
        version = edited.json().version;

        const events = await pool.query(
          "SELECT id FROM media.outbox WHERE event->>'type'='policy.changed' AND event->'data'->>'revision'=$1",
          [version.slice(1)],
        );

        expect(events.rowCount).toBe(1);

        await dispatcher.flush(
          50,
          events.rows.map(row => row.id),
        );

        await vi.waitFor(
          () =>
            applies.forEach(apply =>
              expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ enabled })),
            ),
          { timeout: 10_000 },
        );

        if (!enabled)
          applies.forEach(apply =>
            expect(apply).toHaveBeenLastCalledWith({ enabled: false, items: [] }),
          );
      }
    } finally {
      for (const feed of feeds) feed.close();
      bus.close();
    }

    const inbox = await request(notifications, { url: '/v1/notifications', headers });
    expect(inbox.statusCode, inbox.body).toBe(200);
    expect(inbox.json().items).toEqual([]);
    await owner.logout();
    expect((await request(media, { url: base, headers })).statusCode).toBe(401);

    expect((await request(notifications, { url: '/v1/notifications', headers })).statusCode).toBe(
      401,
    );
  }, 30_000);

  it.skipIf(process.env.RELEASE_BROWSER_TEST !== '1')(
    'uses the integrated gateway workspace in a real browser',
    async () => {
      if (!gateway) throw new Error('Browser verification requires RELEASE_GATEWAY_TEST=1');
      vi.stubEnv('CIRCLEUP_GATEWAY_CA_FILE', join(env.tls, 'ca.pem'));

      vite = await createServer({
        root: 'apps/web',
        mode: 'member',
        server: {
          host: '127.0.0.1',
          port: env.frontendPort,
          strictPort: true,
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
        frontendSockets.add(socket);
        socket.once('close', () => frontendSockets.delete(socket));
      });

      await vite.listen();

      browser = await chromium.launch({
        channel: process.platform === 'win32' ? 'chrome' : undefined,
      });

      const context = await browser.newContext({ ignoreHTTPSErrors: true }); // Disposable test CA, never production configuration.
      const page = await context.newPage();
      const startupErrors: string[] = [];
      page.on('pageerror', error => startupErrors.push(error.message));

      page.on('requestfailed', request =>
        startupErrors.push(new URL(request.url()).pathname + ': ' + request.failure()?.errorText),
      );

      page.on('response', response => {
        if (response.status() >= 400)
          startupErrors.push(response.status() + ' ' + new URL(response.url()).pathname);
      });

      await page.goto(env.webOrigin);

      try {
        await page.getByLabel('Email', { exact: true }).waitFor({ timeout: 10_000 });
      } catch {
        if (
          startupErrors.some(error => error.includes('net::ERR_NETWORK_CHANGED')) &&
          !(await page.locator('body').innerText()).trim()
        ) {
          // A fresh Docker network can invalidate Chromium's initial asset requests on Linux.
          // Retry only this blank pre-login startup, before any account data or mutation.
          startupErrors.length = 0;
          await page.reload();
          await page.getByLabel('Email', { exact: true }).waitFor({ timeout: 10_000 });
        } else {
          // Startup happens before entering account data; surface asset/runtime failures instead of a generic locator timeout.
          throw new Error(
            'Member UI startup failed: ' +
              startupErrors.join('; ') +
              '; page: ' +
              (await page.locator('body').innerText()).slice(0, 500),
          );
        }
      }

      const email = randomUUID() + '@example.test';
      await page.getByLabel('Email', { exact: true }).fill(email);
      await page.getByRole('button', { name: 'Request code', exact: true }).click();
      await vi.waitFor(() => expect(env.mailbox.read(email).length).toBe(1));
      await page.getByLabel('Verification code').fill(env.mailbox.read(email)[0].code);
      await page.getByLabel('Display name').fill('Integrated browser');
      await page.getByLabel('Date of birth (YYYY-MM-DD)').fill('2000-01-01');
      await page.getByRole('button', { name: 'I accept the terms and privacy policy' }).click();
      await page.getByRole('button', { name: 'Verify and sign in' }).click();
      await page.getByRole('button', { name: 'My circles', exact: true }).click();
      await page.getByLabel('Group name').fill('Browser circle');

      const createdGroup = page.waitForResponse(
        response =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname.endsWith('/groups'),
        { timeout: 15_000 },
      );

      await page.getByRole('button', { name: 'Create group', exact: true }).click();
      const groupResponse = await createdGroup;
      expect(groupResponse.status()).toBe(201);
      const groupId: string = (await groupResponse.json()).id;
      await page.getByRole('tab', { name: 'Members', exact: true }).click();
      await page.getByRole('button', { name: 'Create invitation', exact: true }).waitFor();
      await page.screenshot({ path: '.tmp/release-connected-web.png', fullPage: true });
      await page.getByRole('button', { name: 'Memories', exact: true }).click();
      await page.getByLabel('Choose group').selectOption({ label: 'Browser circle' });
      const inboxLoad = page.waitForResponse(response => response.url().endsWith('/v1/notifications'));
      await page.getByRole('button', { name: 'Notifications', exact: true }).click();
      expect((await inboxLoad).status()).toBe(200);
      await page.getByText('No notifications yet.', { exact: true }).waitFor();

      const account = await env.identityPool.query(
        'SELECT id FROM identity.accounts WHERE email=$1',
        [email],
      );

      expect(account.rowCount).toBe(1);
      const userId: string = account.rows[0].id;
      const notificationId = randomUUID();

      await notificationPool.query(
        'INSERT INTO notifications(id,user_id,kind,title,group_id) VALUES ($1,$2,$3,$4,$5)',
        [notificationId, userId, 'invite.created', 'Browser circle update', groupId],
      );

      await page.getByRole('button', { name: 'Refresh inbox', exact: true }).click();
      await page.getByRole('heading', { name: 'Browser circle update', exact: true }).waitFor();
      await page.getByRole('button', { name: 'Unread only', exact: true }).click();
      await page.getByRole('button', { name: 'Mark read', exact: true }).click();
      await page.getByText('No unread notifications on loaded pages.', { exact: true }).waitFor();

      const stored = await notificationPool.query(
        'SELECT is_read FROM notifications WHERE id=$1 AND user_id=$2',
        [notificationId, userId],
      );

      expect(stored.rows[0].is_read).toBe(true);

      const refreshedInbox = page.waitForResponse(
        response =>
          response.request().method() === 'GET' &&
          new URL(response.url()).pathname.endsWith('/notifications'),
      );

      await page.getByRole('button', { name: 'Refresh inbox', exact: true }).click();
      const refreshedItems = (await (await refreshedInbox).json()).items;

      expect(refreshedItems).toContainEqual(
        expect.objectContaining({ id: notificationId, read: true }),
      );

      await page.getByText('No unread notifications on loaded pages.', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Unread only', exact: true }).click();
      await page.getByRole('heading', { name: 'Browser circle update', exact: true }).waitFor();
      expect(await page.locator('select[name=email]').inputValue()).toBe('off');
      expect(await page.locator('select[name=push]').inputValue()).toBe('on');
      await page.locator('select[name=email]').selectOption('on');
      await page.locator('select[name=push]').selectOption('off');
      await page.getByRole('button', { name: 'Save settings', exact: true }).click();
      await page.getByText('Settings saved.', { exact: true }).waitFor();

      const preferences = await notificationPool.query(
        'SELECT email_enabled,push_enabled FROM notification_preferences WHERE user_id=$1',
        [userId],
      );

      expect(preferences.rows[0]).toMatchObject({ email_enabled: true, push_enabled: false });
      await page.getByRole('button', { name: 'Turn on notifications in this browser', exact: true }).click();

      await page
        .getByText('Notifications are blocked. Allow them in your browser settings and try again.', {
          exact: true,
        })
        .waitFor();

      await page.getByRole('button', { name: 'Open my circles', exact: true }).click();
      await page.locator('section[aria-label=Groups]').waitFor();
      await page.getByRole('button', { name: 'Browser circle', exact: true }).click();
      await page.getByRole('tab', { name: 'Members', exact: true }).click();
      await page.getByRole('button', { name: 'Create invitation', exact: true }).waitFor();

      // Chat between the browser and a second member who uses the phone's API.
      const friend = await env.nativeLogin();
      const asFriend = async (path: string, method = 'GET', body?: object) => env.trustedFetch(
        gateway!.origin + '/v1/groups' + path,
        {
          method,
          headers: {
            Authorization: 'Bearer ' + (await friend.access()),
            'X-CircleUp-Client': 'mobile',
            'Idempotency-Key': randomUUID(),
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body && JSON.stringify(body),
        },
      );

      await page.getByLabel('Email or phone with country code (blank for link)').fill(friend.identity!.email);
      await page.getByRole('button', { name: 'Create invitation', exact: true }).click();
      const [invite] = await vi.waitFor(async () => {
        const { items } = await (await asFriend('/invites/mine')).json();
        expect(items).toHaveLength(1);
        return items;
      });
      expect((await asFriend(`/invites/${invite.id}/response`, 'POST', { decision: 'accept' })).ok).toBe(true);

      await page.getByRole('tab', { name: 'Chat', exact: true }).click();
      const chat = page.getByRole('region', { name: 'Browser circle chat' });
      await chat.getByText('No messages yet').waitFor();
      await page.getByText('Live updates connected').waitFor();
      await chat.getByRole('textbox', { name: 'Message' }).fill('Hello from the browser');
      await chat.getByRole('textbox', { name: 'Message' }).press('Enter');
      // Look in the message list only; the text box holds the same words until the send finishes.
      await chat.getByRole('log').getByText('Hello from the browser', { exact: true }).waitFor();
      expect((await (await asFriend(`/${groupId}/messages`)).json()).items).toMatchObject([
        { body: 'Hello from the browser', senderId: userId },
      ]);

      // Nobody refreshes the page: the reply must arrive over the live connection.
      expect((await asFriend(`/${groupId}/messages`, 'POST', { body: 'Hello from the phone' })).status).toBe(201);
      await chat.getByText('Hello from the phone', { exact: true }).waitFor({ timeout: 10_000 });
      await page.screenshot({ path: '.tmp/release-chat-web.png', fullPage: true });
      await chat.getByRole('button', { name: /^Delete message from .*: Hello from the phone$/ }).click();
      await chat.getByRole('button', { name: 'Delete', exact: true }).click();
      await chat.getByRole('log').getByText('Hello from the phone', { exact: true }).waitFor({ state: 'detached' });
      expect((await (await asFriend(`/${groupId}/messages`)).json()).items).toHaveLength(1);

      await page.getByRole('button', { name: 'Profile', exact: true }).click();
      await page.getByLabel('Display name', { exact: true }).fill('Updated browser member');
      await page.getByRole('button', { name: 'Save profile', exact: true }).click();
      await page.getByText('Profile saved.', { exact: true }).waitFor();
      await page.getByRole('button', { name: 'Home', exact: true }).click();
      await page.getByRole('button', { name: 'Profile', exact: true }).click();

      await expect
        .poll(() => page.getByLabel('Display name', { exact: true }).inputValue())
        .toBe('Updated browser member');

      await page.getByRole('button', { name: 'Sign out', exact: true }).click();
      await page.getByRole('button', { name: 'Request code', exact: true }).waitFor();
      await context.close();
    },
    60_000,
  );

  it('persists only the current member name through APISIX and rejects DOB changes and logout', async () => {
    if (!gateway) throw new Error('Profile integration requires RELEASE_GATEWAY_TEST=1');
    const member = await env.nativeLogin();
    const other = await env.nativeLogin();

    const headers = {
      Authorization: 'Bearer ' + (await member.access()),
      'X-CircleUp-Client': 'mobile',
    };

    const path = gateway.origin + '/v1/auth/profile';

    const before = (
      await env.identityPool.query(
        'SELECT date_of_birth::text FROM identity.accounts WHERE id=$1',
        [member.identity!.userId],
      )
    ).rows[0];

    const changed = await env.trustedFetch(path, {
      method: 'PATCH',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: '  Persisted profile  ' }),
    });

    expect(changed.status).toBe(200);
    expect(changed.headers.get('cache-control')).toBe('no-store');

    expect(await changed.json()).toEqual({
      id: member.identity!.userId,
      email: member.identity!.email,
      displayName: 'Persisted profile',
      region: 'IN',
      dateOfBirthLocked: true,
      teacher: false,
    });

    const locked = await env.trustedFetch(path, {
      method: 'PATCH',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Should not change', dateOfBirth: '2001-01-01' }),
    });

    expect(locked.status).toBe(400);

    const after = (
      await env.identityPool.query(
        'SELECT date_of_birth::text, display_name FROM identity.accounts WHERE id=$1',
        [member.identity!.userId],
      )
    ).rows[0];

    expect(after).toEqual({
      date_of_birth: before.date_of_birth,
      display_name: 'Persisted profile',
    });

    expect(await (await env.trustedFetch(path, { headers })).json()).toMatchObject({
      displayName: after.display_name,
    });

    const otherProfile = await env.trustedFetch(path, {
      headers: {
        ...headers,
        Authorization: 'Bearer ' + (await other.access()),
      },
    });

    expect(await otherProfile.json()).toMatchObject({
      id: other.identity!.userId,
      displayName: 'Member',
    });

    await member.logout();
    expect((await env.trustedFetch(path, { headers })).status).toBe(401);
  });

  it('reuses the normal mobile login owner for connected group features', async () => {
    if (!gateway) throw new Error('Mobile integration requires RELEASE_GATEWAY_TEST=1');
    const controller = new LoginController(createMobileApi(gateway.origin + '/v1'));
    const email = randomUUID() + '@example.test';

    await controller.requestCode(email, {
      displayName: 'Mobile member',
      dateOfBirth: '2000-01-01',
      region: 'IN',
      consentVersion: 'v1',
    });

    await controller.verify(env.mailbox.read(email).at(-1)!.code);
    expect(controller.state.screen).toBe('groups');
    const member = await controllerMemberSession(controller);
    const token = await member.access();
    expect(member.identity?.email).toBe(email);

    const groups = await env.trustedFetch(gateway.origin + '/v1/groups', {
      headers: { Authorization: 'Bearer ' + token },
    });

    expect(groups.status).toBe(200);
    await controller.logout();
    await expect(member.access()).rejects.toThrow();

    expect(
      (
        await env.trustedFetch(gateway.origin + '/v1/groups', {
          headers: { Authorization: 'Bearer ' + token },
        })
      ).status,
    ).toBe(401);
  });
});
