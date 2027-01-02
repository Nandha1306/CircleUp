import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { WebSocket as NodeWebSocket } from 'ws';
import { Redis } from 'ioredis';
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';
import { chromium, type Browser } from 'playwright-core';
import { completeEnvironment } from './helpers/a05-complete.js';
import { createNativeClient } from '../packages/realtime-client/native.js';
import type { SocketTransport } from '../packages/realtime-client/client.js';
import { ProducerOutbox, queueGroupChange } from '../packages/events/producer.js';
import { EventStream } from '../packages/events/stream.js';
import { GroupFeed } from '../services/realtime/src/group-feed.js';
import { realtimePool } from '../services/realtime/src/events/database.js';

describe.skipIf(process.env.A05_FULL_TEST !== '1')(
  'A05 actual producer, actor and screen integration',
  { timeout: 60_000 },
  () => {
    let env: Awaited<ReturnType<typeof completeEnvironment>>;
    let vite: ViteDevServer;
    let browser: Browser;

    beforeAll(async () => {
      env = await completeEnvironment();
      vi.stubGlobal('fetch', env.trustedFetch);
    }, 30_000);

    afterAll(async () => {
      const failures: unknown[] = [];

      for (const close of [() => browser?.close(), () => vite?.close(), () => env?.close()]) {
        try {
          await close();
        } catch (error) {
          failures.push(error);
        }
      }

      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      if (failures.length) throw new AggregateError(failures, 'A05 cleanup failed');
    }, 30_000);

    it('uses real signup, recipient-bound join, snapshots and automatic producer delivery for native', async () => {
      const owner = await env.nativeLogin();
      const other = await env.nativeLogin();
      const third = await env.nativeLogin();

      const created = await env.api(owner, env.urls.groups, '/v1/groups', 'POST', {
        name: 'Native integration',
      });

      expect(created.status).toBe(201);
      const groupId = created.body.id;

      for (const participant of [other, third]) {
        const invite = await env.api(
          owner,
          env.urls.groups,
          `/v1/groups/${groupId}/invites`,
          'POST',
          { channel: 'email', email: participant.identity!.email },
        );

        expect(invite.status).toBe(201);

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

      const snapshots: { pins: { id: string }[] }[] = [];
      let cleared = false;
      const sockets: NodeWebSocket[] = [];

      const client = createNativeClient({
        actorKey: other.identity!.userId + '/' + other.identity!.sessionId,
        apiOrigin: env.urls.realtime,
        socketUrl: env.urls.realtime.replace('https:', 'wss:') + '/v1/realtime/socket',
        token: signal => other.access(signal),
        fetch: env.trustedFetch,
        socket: url => {
          const socket = new NodeWebSocket(url, { ca: env.ca });
          sockets.push(socket);
          return socket as unknown as SocketTransport;
        },
        snapshot: async (_group, signal) => {
          const response = await env.trustedFetch(
            env.urls.location + `/v1/groups/${groupId}/location`,
            {
              signal,
              headers: { Authorization: 'Bearer ' + (await other.access(signal)) },
            },
          );

          if (!response.ok)
            throw Object.assign(new Error('Denied snapshot'), { status: response.status });
          return response.json();
        },
        apply: (_group, value) => snapshots.push(value as { pins: { id: string }[] }),
        clear: () => {
          cleared = true;
        },
      });

      try {
        client.subscribe(groupId);
        client.connect();
        await vi.waitFor(() => expect(snapshots.length).toBeGreaterThan(0), { timeout: 10_000 });
        const key = randomUUID();
        const body = { latitude: 0.001, longitude: 0.001, label: 'Native live pin' };

        const pin = await env.api(
          owner,
          env.urls.location,
          `/v1/groups/${groupId}/location/pins`,
          'POST',
          body,
          undefined,
          key,
        );

        expect(pin.status).toBe(201);

        expect(
          (
            await env.api(
              owner,
              env.urls.location,
              `/v1/groups/${groupId}/location/pins`,
              'POST',
              body,
              undefined,
              key,
            )
          ).body.id,
        ).toBe(pin.body.id);

        await vi.waitFor(
          () => expect(snapshots.at(-1)!.pins.some(p => p.id === pin.body.id)).toBe(true),
          { timeout: 10_000 },
        );

        const rows = await env.locations.query(
          "SELECT count(*)::int AS n FROM location_event_outbox WHERE payload->'data'->>'groupId'=$1",
          [groupId],
        );

        expect(rows.rows[0].n).toBe(1);
        const raw = new Redis(process.env.REALTIME_REPLAY_URL!);

        try {
          sockets.at(-1)!.close();
          await raw.pexpire(`realtime:replay:{${groupId}}`, 30);
          await new Promise(resolve => setTimeout(resolve, 70));

          const recovered = await env.api(
            owner,
            env.urls.location,
            `/v1/groups/${groupId}/location/pins`,
            'POST',
            { latitude: 0.002, longitude: 0.002, label: 'Native recovered snapshot' },
          );

          expect(recovered.status).toBe(201);

          await vi.waitFor(
            () => expect(snapshots.at(-1)!.pins.some(p => p.id === recovered.body.id)).toBe(true),
            { timeout: 10_000 },
          );

          expect(sockets.length).toBeGreaterThan(1);
        } finally {
          raw.disconnect();
        }

        expect(
          (
            await env.api(
              owner,
              env.urls.groups,
              `/v1/groups/${groupId}/members/${other.identity!.userId}`,
              'DELETE',
            )
          ).status,
        ).toBe(204);

        await vi.waitFor(() => expect(cleared).toBe(true), { timeout: 5000 });

        expect(
          (await env.api(other, env.urls.location, `/v1/groups/${groupId}/location`)).status,
        ).toBe(403);
      } finally {
        client.close();
      }
    });

    it('lets a teen join a circle only after a parent approves the account and the circle, and stops access on withdrawal', async () => {
      const region = 'QT';

      await env.identityPool.query(
        `INSERT INTO identity.policies(scope_type,scope_id,version,age_min,age_max)
      VALUES('region',$1,1,13,90) ON CONFLICT DO NOTHING`,
        [region],
      );

      await env.groups.query(
        `INSERT INTO group_scoped_policy(scope,revision,settings)
      VALUES('region:' || $1,nextval('group_policy_revision_seq'),
        '{"groupMin":2,"groupMax":20,"joinAgeMin":13,"joinAgeMax":120}') ON CONFLICT DO NOTHING`,
        [region],
      );

      const owner = await env.nativeLogin();
      const parent = await env.nativeLogin();

      const teen = await env.nativeLogin(undefined, {
        dateOfBirth: `${new Date().getUTCFullYear() - 15}-01-01`,
        region,
      });

      const groupId = (
        await env.api(owner, env.urls.groups, '/v1/groups', 'POST', { name: 'Family trip' })
      ).body.id;

      await env.groups.query('UPDATE groups SET region=$1 WHERE id=$2', [region, groupId]);

      const invite = await env.api(
        owner,
        env.urls.groups,
        `/v1/groups/${groupId}/invites`,
        'POST',
        { channel: 'link' },
      );

      const join = () =>
        env.api(
          teen,
          env.urls.groups,
          '/v1/groups/invites/response',
          'POST',
          { decision: 'accept' },
          invite.body.link,
        );

      /** Call Identity as a mobile client; the shared api helper does not send that header. */
      const identity = async (
        session: typeof teen,
        path: string,
        method: string,
        body?: object,
      ) => {
        const response = await env.trustedFetch(env.urls.identity + '/v1/auth/' + path, {
          method,
          headers: {
            Authorization: 'Bearer ' + (await session.guardianAccess()),
            'X-CircleUp-Client': 'mobile',
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        });

        return {
          status: response.status,
          body: response.status === 204 ? undefined : await response.json(),
        };
      };

      expect(teen.identity).toBeUndefined();
      expect(teen.waitingForParent).toBe(true);
      const teenUserId = teen.waitingIdentity!.userId;
      await expect(teen.access()).rejects.toMatchObject({ code: 'PARENT_APPROVAL_REQUIRED' });
      await expect(join()).rejects.toMatchObject({ code: 'PARENT_APPROVAL_REQUIRED' });

      const link = await identity(teen, 'guardian-links', 'POST', {
        email: parent.identity!.email,
      });

      expect(link.status).toBe(201);

      expect(
        (
          await identity(parent, `guardian-links/${link.body.id}/decision`, 'POST', {
            decision: 'accept',
            consentVersion: 'v1',
          })
        ).status,
      ).toBe(204);

      await teen.refresh();
      expect(teen.identity?.userId).toBe(teenUserId);

      const members = () => env.api(teen, env.urls.groups, `/v1/groups/${groupId}/members`);
      expect(await join()).toMatchObject({ status: 202, body: { status: 'waiting_for_parent' } });
      expect((await members()).status).toBe(404);

      expect(
        (await env.api(owner, env.urls.groups, '/v1/groups/join-approvals')).body.items,
      ).toEqual([]);

      const [request] = (await env.api(parent, env.urls.groups, '/v1/groups/join-approvals')).body
        .items;

      expect(request).toMatchObject({
        groupName: 'Family trip',
        child: { id: teen.identity!.userId },
      });

      const approve = (person: typeof teen) =>
        env.api(person, env.urls.groups, `/v1/groups/join-approvals/${request.id}`, 'POST', {
          decision: 'accept',
        });

      expect((await approve(owner)).status).toBe(404);
      expect((await approve(teen)).status).toBe(404);
      expect((await approve(parent)).status).toBe(204);
      expect((await members()).status).toBe(200);

      const family = async (person: typeof teen) =>
        (await env.api(person, env.urls.groups, '/v1/groups/children')).body.items;

      expect(await family(parent)).toMatchObject([
        { id: teen.identity!.userId, groups: [{ id: groupId }] },
      ]);

      expect(await family(owner)).toEqual([]);

      expect((await identity(parent, `guardian-links/${link.body.id}`, 'DELETE')).status).toBe(204);
      expect(await family(parent)).toEqual([]);
      expect((await members()).status).toBe(401);
    });

    it('rejects fixture identities and member attempts to use admin policy routes', async () => {
      for (const origin of [env.urls.groups, env.urls.location]) {
        const path =
          origin === env.urls.groups ? '/v1/groups' : `/v1/groups/${randomUUID()}/location`;

        expect(
          (await env.trustedFetch(origin + path, { headers: { Authorization: 'Bearer local-1' } }))
            .status,
        ).toBe(401);
      }

      const member = await env.nativeLogin();

      expect(
        (await env.api(member, env.urls.groups, '/v1/admin/policies/groups?scopeType=global'))
          .status,
      ).toBe(403);
    });

    it('rolls back an outbox write with its owner transaction', async () => {
      const groupId = randomUUID();
      const client = await env.groups.connect();

      try {
        await client.query('BEGIN');

        await queueGroupChange(client, 'groups', groupId, {
          userId: randomUUID(),
          action: 'joined',
          revision: 1,
        });

        expect(
          (
            await client.query(
              "SELECT id FROM group_event_outbox WHERE payload->'data'->>'groupId'=$1",
              [groupId],
            )
          ).rowCount,
        ).toBe(1);

        await client.query('ROLLBACK');

        expect(
          (
            await client.query(
              "SELECT id FROM group_event_outbox WHERE payload->'data'->>'groupId'=$1",
              [groupId],
            )
          ).rowCount,
        ).toBe(0);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    });

    it('retains a failed publish and retries the same stable event ID', async () => {
      env.pause(true);
      await new Promise(resolve => setTimeout(resolve, 150));
      const client = await env.locations.connect();
      const groupId = randomUUID();

      try {
        await queueGroupChange(client, 'location', groupId);
      } finally {
        client.release();
      }

      const row = (
        await env.locations.query(
          "SELECT id FROM location_event_outbox WHERE payload->'data'->>'groupId'=$1",
          [groupId],
        )
      ).rows[0];

      const publisher = new ProducerOutbox(env.locations, 'location');

      try {
        await publisher.tick(async () => {
          throw new Error('Simulated transport unavailable');
        });

        expect(
          (
            await env.locations.query(
              'SELECT published_at,lease_token FROM location_event_outbox WHERE id=$1',
              [row.id],
            )
          ).rows[0],
        ).toEqual({ published_at: null, lease_token: null });

        await env.locations.query(
          'UPDATE location_event_outbox SET next_attempt_at=now() WHERE id=$1',
          [row.id],
        );

        const ids: string[] = [];

        await publisher.tick(async body => {
          ids.push(JSON.parse(body).id);
        });

        expect(ids).toContain(row.id);

        expect(
          (
            await env.locations.query(
              'SELECT published_at FROM location_event_outbox WHERE id=$1',
              [row.id],
            )
          ).rows[0].published_at,
        ).not.toBeNull();
      } finally {
        env.pause(false);
      }
    });

    it('retries cache outages as pending work and dead-letters poison only after five confirmed failures', async () => {
      const stream = new EventStream(
        process.env.EVENTS_VALKEY_URL!,
        'a05-test-' + randomUUID(),
        'a05-test',
      );

      const pool = realtimePool();
      const groupId = randomUUID();
      const eventId = randomUUID();

      const event = {
        id: eventId,
        type: 'location.changed',
        source: 'location',
        version: 1,
        occurredAt: new Date().toISOString(),
        subject: groupId,
        requestId: randomUUID(),
        data: { groupId },
      };

      try {
        await stream.ready();
        await stream.group();
        const entry = await stream.publish(JSON.stringify(event));
        let available = false;

        // Only this consumer sees the outage. The producer keeps its real cache.
        const feed = new GroupFeed(
          'location',
          stream,
          {
            append: (...args) =>
              available
                ? env.replay.append(...args)
                : Promise.reject(new Error('Cache unavailable')),
          },
          pool,
          0,
        );

        await expect(feed.tick()).rejects.toThrow('Cache unavailable');
        available = true;

        expect(
          (
            await pool.query('SELECT entry_id FROM realtime.delivery_failures WHERE entry_id=$1', [
              entry,
            ])
          ).rowCount,
        ).toBe(0);

        expect(await feed.tick()).toBeGreaterThan(0);
        const poison = await stream.publish('{broken');
        for (let attempt = 1; attempt <= 5; attempt++) await feed.tick();

        expect(
          (
            await pool.query('SELECT attempts FROM realtime.delivery_failures WHERE entry_id=$1', [
              poison,
            ])
          ).rows[0].attempts,
        ).toBe(5);

        expect(await feed.tick()).toBe(0);
      } finally {
        stream.close();
        await pool.end();
      }
    });

    it.skipIf(process.env.A05_BROWSER_TEST !== '1')(
      'renders real web login and receives pins and expired-cursor recovery without manual refresh',
      async () => {
        for (const [key, value] of Object.entries({
          VITE_IDENTITY_ORIGIN: env.urls.identity,
          VITE_GROUPS_ORIGIN: env.urls.groups,
          VITE_LOCATION_ORIGIN: env.urls.location,
          VITE_REALTIME_ORIGIN: env.urls.realtime,
          VITE_REALTIME_SOCKET: env.urls.realtime.replace('https:', 'wss:') + '/v1/realtime/socket',
        }))
          vi.stubEnv(key, value);
        vi.stubEnv('CIRCLEUP_GATEWAY_CA_FILE', process.env.CIRCLEUP_LOCAL_TLS_DIR + '/ca.pem');

        vite = await createServer({
          root: 'apps/web',
          mode: 'member',
          server: { host: '127.0.0.1', port: env.frontendPort, strictPort: true },
        });

        await vite.listen();

        browser = await chromium.launch({
          channel:
            process.env.A05_BROWSER_CHANNEL ||
            (process.platform === 'win32' ? 'chrome' : undefined),
        });

        const context = await browser.newContext({ ignoreHTTPSErrors: true }); // Disposable test CA only.

        await context.addInitScript(() => {
          const original = window.WebSocket;
          const sockets: WebSocket[] = [];
          (window as unknown as { a05Sockets: WebSocket[] }).a05Sockets = sockets;
          (window as unknown as { a05Resyncs: number }).a05Resyncs = 0;

          window.WebSocket = class extends original {
            constructor(url: string | URL, protocols?: string | string[]) {
              super(url, protocols);

              if (String(url).includes('/v1/realtime/socket')) {
                sockets.push(this);

                this.addEventListener('message', event => {
                  if (JSON.parse(String(event.data)).type === 'resync_required')
                    (window as unknown as { a05Resyncs: number }).a05Resyncs++;
                });
              }
            }
          };
        });

        const page = await context.newPage();
        page.setDefaultTimeout(15_000);
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        let tickets = 0;

        page.on('request', request => {
          if (request.url().endsWith('/v1/realtime/tickets')) tickets++;
        });

        await page.goto(env.webOrigin);
        const email = randomUUID() + '@example.test';
        await page.getByLabel('Email', { exact: true }).fill(email);
        await page.getByRole('button', { name: 'Send code', exact: true }).click();
        await vi.waitFor(() => expect(env.mailbox.read(email).length).toBe(1));
        await page.getByLabel('Verification code').fill(env.mailbox.read(email)[0].code);
        await page.getByRole('button', { name: 'Continue', exact: true }).click();
        await page.getByLabel('Display name').fill('Browser owner');
        await page.getByLabel('Date of birth (YYYY-MM-DD)').fill('2000-01-01');
        await page.getByRole('checkbox', { name: 'I accept the terms and privacy policy' }).check();
        await page.getByRole('button', { name: 'Create account' }).click();
        await page.getByRole('button', { name: 'My circles', exact: true }).click();
        await page.getByLabel('Group name').fill('Browser integration');
        await page.getByRole('button', { name: 'Create group', exact: true }).click();
        await page.getByRole('tab', { name: 'Members', exact: true }).click();
        await page.getByRole('button', { name: 'Create invitation', exact: true }).click();

        await vi.waitFor(
          async () =>
            expect(await page.getByLabel('Invitation link or token').inputValue()).toContain('#'),
          { timeout: 5000 },
        );

        const invitation = await page.getByLabel('Invitation link or token').inputValue();
        const participant = await env.nativeLogin();
        const third = await env.nativeLogin();

        for (const member of [participant, third]) {
          expect(
            (
              await env.api(
                member,
                env.urls.groups,
                '/v1/groups/invites/response',
                'POST',
                { decision: 'accept' },
                invitation,
              )
            ).status,
          ).toBe(204);

          // Link invitations are one-use: create the next actual owner invitation in the browser.
          if (member === participant) {
            await page.getByRole('button', { name: 'Create invitation', exact: true }).click();

            await vi.waitFor(
              async () =>
                expect(await page.getByLabel('Invitation link or token').inputValue()).not.toBe(
                  invitation,
                ),
              { timeout: 5000 },
            );

            const next = await page.getByLabel('Invitation link or token').inputValue();

            expect(
              (
                await env.api(
                  third,
                  env.urls.groups,
                  '/v1/groups/invites/response',
                  'POST',
                  { decision: 'accept' },
                  next,
                )
              ).status,
            ).toBe(204);

            break;
          }
        }

        const list = await env.api(participant, env.urls.groups, '/v1/groups');
        const groupId = list.body.items[0].id;
        await page.getByText('Live updates connected', { exact: true }).waitFor();

        expect(
          (
            await env.api(
              participant,
              env.urls.location,
              `/v1/groups/${groupId}/location/pins`,
              'POST',
              { latitude: 0.001, longitude: 0.001, label: 'Browser live pin' },
            )
          ).status,
        ).toBe(201);

        // Pins are listed on the circle's Map tab.
        await page.getByRole('tab', { name: 'Map', exact: true }).click();
        await page.getByText('Pin · Browser live pin', { exact: true }).waitFor();
        const before = tickets;
        const raw = new Redis(process.env.REALTIME_REPLAY_URL!);

        try {
          await page.evaluate(() => {
            for (const socket of (window as unknown as { a05Sockets: WebSocket[] }).a05Sockets)
              socket.close();
          });

          await raw.pexpire(`realtime:replay:{${groupId}}`, 30);
          await new Promise(resolve => setTimeout(resolve, 70));

          expect(
            (
              await env.api(
                participant,
                env.urls.location,
                `/v1/groups/${groupId}/location/pins`,
                'POST',
                { latitude: 0.002, longitude: 0.002, label: 'Recovered real snapshot' },
              )
            ).status,
          ).toBe(201);

          await page.getByText('Pin · Recovered real snapshot', { exact: true }).waitFor();
          // The pin can arrive before the reconnect asks for its ticket, so wait for it.
          await vi.waitFor(() => expect(tickets).toBeGreaterThan(before), { timeout: 15_000 });
          expect(errors).toEqual([]);

          expect(
            await page.evaluate(() => (window as unknown as { a05Resyncs: number }).a05Resyncs),
          ).toBeGreaterThan(1);

          mkdirSync('.tmp', { recursive: true });

          await page.screenshot({
            path: '.tmp/a05-member-live.png',
            fullPage: true,
            mask: [page.getByLabel('Invitation link or token')],
          });
        } finally {
          raw.disconnect();
        }

        await page.getByRole('button', { name: 'Sign out', exact: true }).click();
        await page.getByRole('button', { name: 'Send code' }).waitFor();
        await context.close();
      },
    );
  },
);
