import { it, expect, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join as pathJoin } from 'node:path';
import * as grpc from '@grpc/grpc-js';
import { createService } from '../../../packages/server/index.js';
import { localCertificates } from '../../../scripts/local/certificates.js';
import { register } from './routes.js';
import { getPool } from './db.js';
import { membershipService, startMembership } from './membership.js';

type MemberListRpcClient = grpc.Client & {
  ListEligibleGroupMembers(
    request: { groupId: string; pageSize: number; pageToken: string; includeForming?: boolean },
    options: grpc.CallOptions,
    callback: (
      error: grpc.ServiceError | null,
      value?: { userIds: string[]; nextPageToken: string },
    ) => void,
  ): grpc.ClientUnaryCall;
};

it.skipIf(!process.env.GROUPS_TEST_URL)(
  'tests readiness, membership paging, invitations, concurrent joins and transfer on PostgreSQL',
  async () => {
    const schema = 'test_' + randomUUID().replaceAll('-', '');
    const url = new URL(process.env.GROUPS_TEST_URL!);
    url.searchParams.set('options', '-c search_path=' + schema);
    vi.stubEnv('DATABASE_URL', url.href);
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('GROUPS_MEMBERSHIP_TLS_DIR', '');
    vi.stubEnv('GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS', '');
    const app = createService('groups', register),
      db = getPool();
    const api = (
      user: number,
      method: 'POST' | 'GET' | 'DELETE' | 'PUT',
      path: string,
      payload?: object,
      token = '',
    ) =>
      app.inject({
        method,
        url: '/v1/' + path,
        headers: {
          authorization: 'Bearer local-' + user,
          'invite-token': token,
          'idempotency-key': randomUUID(),
        },
        payload,
      });
    try {
      await db.query('CREATE SCHEMA ' + schema);
      expect((await app.inject('/readyz')).statusCode).toBe(503);
      for (const file of [
        '001_group_foundation',
        '002_invites',
        '003_policy_version',
        '004_event_outbox',
        '005_scoped_policy',
        '006_join_approvals',
        '007_school_groups',
        '008_admin_groups',
        '009_member_blocks',
        '010_class_location',
        '011_invite_emails',
        '012_group_organizations',
        '013_join_links',
        // 014 is left out: it moves the policy version this test starts from.
        '015_closed_groups',
        '016_chat',
        '017_chat_policy',
        '018_chat_photos',
        '019_chat_marks',
      ])
        await db.query(
          readFileSync('services/groups/migrations/' + file + '.sql', 'utf8'),
        );
      expect((await app.inject('/readyz')).statusCode).toBe(200);
      expect((await app.inject('/v1/groups')).statusCode).toBe(401);
      const update = (max_size: number) =>
        api(1, 'PUT', 'admin/policies/groups', {
          scope: { type: 'global' },
          expectedVersion: 'v1',
          reason: 'Exercise final seat',
          values: {
            groupMin: 2,
            groupMax: max_size,
            joinAgeMin: 18,
            joinAgeMax: 90,
            chatEnabled: true,
          },
        });
      expect((await update(1)).statusCode).toBe(400);
      expect((await update(2)).statusCode).toBe(200);
      expect((await update(3)).statusCode).toBe(409);
      expect(
        (await api(1, 'GET', 'admin/policies/groups?scopeType=global')).json(),
      ).toMatchObject({ version: 'v2', values: { groupMax: 2 } });
      expect(
        (await api(2, 'GET', 'admin/policies/groups?scopeType=global'))
          .statusCode,
      ).toBe(403);
      const regional = await api(1, 'GET', 'admin/policies/groups?scopeType=region&scopeId=US');
      const inherited = regional.json();
      const regionEdit = { scope: { type: 'region', id: 'US' }, expectedVersion: inherited.version,
        reason: 'Regional test', values: { ...inherited.values, groupMax: 4 } };
      const changed = await api(1, 'PUT', 'admin/policies/groups', regionEdit);
      expect(changed.statusCode).toBe(200);
      expect((await api(1, 'PUT', 'admin/policies/groups', regionEdit)).statusCode).toBe(409);
      const history = await api(1, 'GET', 'admin/policies/groups/history?scopeType=region&scopeId=US');
      expect(history.json().items).toHaveLength(1);
      const restored = await api(1, 'POST', 'admin/policies/groups/rollback', {
        scope: regionEdit.scope, version: 'v' + history.json().items[0].version,
        expectedVersion: changed.json().version, reason: 'Restore regional policy',
      });
      expect(restored.statusCode).toBe(200);
      expect(restored.json().version).not.toBe(changed.json().version);
      const competing = {
        ...regionEdit,
        expectedVersion: restored.json().version,
        values: { ...regionEdit.values, groupMin: 3 },
      };
      const writes = await Promise.all([
        api(1, 'PUT', 'admin/policies/groups', competing),
        api(1, 'PUT', 'admin/policies/groups', competing),
      ]);
      expect(writes.map(response => response.statusCode).sort()).toEqual([200, 409]);
      const regionalHistory = await api(1, 'GET', 'admin/policies/groups/history?scopeType=region&scopeId=US');
      expect(regionalHistory.json().items).toHaveLength(3);
      const teenEdit = (joinAgeMin: number) => api(1, 'PUT', 'admin/policies/groups', {
        scope: { type: 'region', id: 'SG' }, expectedVersion: inherited.version,
        reason: 'Admit teens approved by a parent', values: { ...inherited.values, joinAgeMin },
      });
      expect((await teenEdit(12)).statusCode).toBe(400);
      expect((await teenEdit(13)).json()).toMatchObject({ values: { joinAgeMin: 13 } });

      // Demo user 3 is the parent of demo user 4, who is 17.
      const teenGroup = async () => {
        const id = (await api(1, 'POST', 'groups', { name: 'Teen trip' })).json().id;
        await db.query("UPDATE groups SET region='SG' WHERE id=$1", [id]);
        return id as string;
      };
      const invited = async (id: string) =>
        (await api(1, 'POST', 'groups/' + id + '/invites', { channel: 'link' })).json().link.split('#')[1];
      const accept = (n: number, token: string) =>
        api(n, 'POST', 'groups/invites/response', { decision: 'accept' }, token);
      const waitingFor = async (n: number) => (await api(n, 'GET', 'groups/join-approvals')).json();
      const answer = (n: number, id: string, decision: string) =>
        api(n, 'POST', 'groups/join-approvals/' + id, { decision });
      const memberCount = async (id: string) =>
        (await api(1, 'GET', 'groups/' + id + '/members')).json().items.length;

      const first = await teenGroup();
      const firstToken = await invited(first);
      expect((await accept(4, firstToken)).json()).toEqual({ status: 'waiting_for_parent' });
      expect((await accept(4, firstToken)).statusCode).toBe(202);
      expect((await accept(4, await invited(first))).statusCode).toBe(409);
      expect(await memberCount(first)).toBe(1);

      expect(await waitingFor(2)).toEqual({ items: [], mine: [] });
      expect((await waitingFor(4)).mine).toMatchObject([{ groupName: 'Teen trip', status: 'pending' }]);
      const { items: [asked] } = await waitingFor(3);
      expect(asked).toMatchObject({ memberCount: 1, child: { displayName: 'User 4' } });
      for (const outsider of [1, 2, 4]) {
        expect((await answer(outsider, asked.id, 'accept')).statusCode).toBe(404);
      }

      const taps = await Promise.all([1, 2, 3].map(() => answer(3, asked.id, 'accept')));
      expect(taps.map(tap => tap.statusCode)).toEqual([204, 204, 204]);
      expect(await memberCount(first)).toBe(2);
      expect((await answer(3, asked.id, 'decline')).statusCode).toBe(409);
      // A new group starts at 1 and each join adds one, so three taps joined only once.
      expect((await db.query('SELECT membership_revision::int AS revision FROM groups WHERE id=$1', [first])).rows[0].revision)
        .toBe(2);

      // The parent dashboard lists circles without exposing the other members.
      const teenId = '44444444-4444-4444-8444-444444444444';
      const family = (await api(3, 'GET', 'groups/children')).json().items;
      expect(family).toMatchObject([{ id: teenId, groups: [{ id: first, role: 'member', memberCount: 2 }] }]);
      expect(JSON.stringify(family)).not.toContain('11111111');
      expect((await api(2, 'GET', 'groups/children')).json()).toEqual({ items: [] });

      const takeOut = (n: number, id: string) => api(n, 'DELETE', `groups/children/${teenId}/groups/${id}`);
      for (const outsider of [1, 2, 4]) expect((await takeOut(outsider, first)).statusCode).toBe(404);
      expect((await takeOut(3, randomUUID())).statusCode).toBe(404);
      const own = (await api(4, 'POST', 'groups', { name: 'Own circle' })).json().id;
      expect((await takeOut(3, own)).statusCode).toBe(409);
      expect((await Promise.all([takeOut(3, first), takeOut(3, first)])).map(r => r.statusCode)).toEqual([204, 204]);
      expect(await memberCount(first)).toBe(1);
      expect((await db.query('SELECT membership_revision::int AS revision FROM groups WHERE id=$1', [first])).rows[0].revision)
        .toBe(3);
      // Coming back needs a new invitation and a new approval.
      expect((await accept(4, await invited(first))).statusCode).toBe(202);
      await answer(3, (await waitingFor(3)).items[0].id, 'decline');

      const second = await teenGroup();
      await accept(4, await invited(second));
      const refused = (await waitingFor(3)).items[0].id;
      expect((await answer(3, refused, 'decline')).statusCode).toBe(204);
      expect(await memberCount(second)).toBe(1);
      expect((await waitingFor(4)).mine).toMatchObject([{ status: 'declined' }, { status: 'declined' }]);

      // A request nobody answered closes, and the teen can use a new invitation.
      await accept(4, await invited(second));
      expect((await waitingFor(4)).mine).toMatchObject([{ status: 'pending' }, { status: 'declined' }]);
      const late = (await waitingFor(3)).items[0].id;
      await db.query("UPDATE group_join_approvals SET expires_at=now()-interval '1 minute' WHERE id=$1", [late]);
      expect((await waitingFor(3)).items).toEqual([]);
      expect((await answer(3, late, 'accept')).statusCode).toBe(409);
      expect((await accept(4, await invited(second))).statusCode).toBe(202);

      // The last seat can be taken while the parent is deciding.
      const full = (await waitingFor(3)).items[0].id;
      await db.query(
        `UPDATE group_scoped_policy SET settings=settings||'{"groupMin":1,"groupMax":1}' WHERE scope='region:SG'`);
      expect((await answer(3, full, 'accept')).statusCode).toBe(409);
      expect((await waitingFor(3)).items).toHaveLength(1);

      const events = await db.query(
        `SELECT count(*)::int AS count FROM group_event_outbox
         WHERE payload->>'type'='policy.changed' AND payload->'data'->'scope'->>'id'='US'`,
      );
      expect(events.rows[0].count).toBe(3);
      const regionalGroup = (await api(1, 'POST', 'groups', { name: 'Regional trip' })).json();
      await db.query("UPDATE groups SET region='US' WHERE id=$1", [regionalGroup.id]);
      const regionalPath = 'groups/' + regionalGroup.id;
      const regionalInvite = (await api(1, 'POST', regionalPath + '/invites', { channel: 'link' }))
        .json().link.split('#')[1];
      expect((await api(2, 'POST', 'groups/invites/response', { decision: 'accept' }, regionalInvite)).statusCode).toBe(204);
      expect((await api(1, 'GET', regionalPath)).json().status).toBe('forming');
      const org = randomUUID();
      await db.query('UPDATE groups SET organization_id=$1 WHERE id=$2', [org, regionalGroup.id]);
      const orgPolicy = (await api(1, 'GET', 'admin/policies/groups?scopeType=organization&scopeId=' + org)).json();
      const orgEdit = await api(1, 'PUT', 'admin/policies/groups', {
        scope: { type: 'organization', id: org }, expectedVersion: orgPolicy.version,
        reason: 'Organization override', values: { ...orgPolicy.values, groupMin: 2 },
      });
      expect(orgEdit.statusCode).toBe(200);
      expect((await api(1, 'GET', regionalPath)).json().status).toBe('active');
      const group = (await api(1, 'POST', 'groups', { name: 'Trip', currency: 'EUR' })).json();
      expect(group.id).toBeTruthy();
      const path = 'groups/' + group.id;
      expect((await api(2, 'GET', path + '/members')).statusCode).toBe(404);
      const invite = async (body: object = { channel: 'link' }) =>
        (await api(1, 'POST', path + '/invites', body))
          .json()
          .link.split('#')[1];
      const join = (n: number, t: string) =>
        api(n, 'POST', 'groups/invites/response', { decision: 'accept' }, t);
      const declined = await invite();
      expect(
        (
          await api(2, 'GET', 'groups/invites/preview', undefined, declined)
        ).json().groupName,
      ).toBe('Trip');
      expect(
        (
          await api(
            2,
            'POST',
            'groups/invites/response',
            { decision: 'decline' },
            declined,
          )
        ).statusCode,
      ).toBe(204);
      expect((await join(2, declined)).statusCode).toBe(409);
      const old = await invite();
      await db.query(
        "UPDATE group_invites SET expires_at=now()-interval '1 hour'",
      );
      expect((await join(2, old)).statusCode).toBe(404);
      expect((await join(4, await invite())).statusCode).toBe(403);
      const email = await invite({
        channel: 'email',
        email: 'user2@example.test',
      });
      const phone = await invite({ channel: 'phone', phone: '+12025550103' });
      expect((await join(3, email)).statusCode).toBe(403);
      expect((await join(2, phone)).statusCode).toBe(403);
      const results = await Promise.all([join(2, email), join(3, phone)]);
      expect(results.map((r) => r.statusCode).sort()).toEqual([204, 409]);
      const winner = results[0].statusCode === 204 ? 2 : 3;
      expect(
        (await join(winner, winner === 2 ? email : phone)).statusCode,
      ).toBe(204);
      const members = (await api(1, 'GET', path + '/members')).json().items;
      expect(members).toHaveLength(2);
      const newOwnerId = members.find(
        (m: { role: string }) => m.role === 'member',
      ).userId;
      const checkTlsDirectory = mkdtempSync(pathJoin(tmpdir(), 'circleup-groups-check-'));
      const checkCertificates = localCertificates(checkTlsDirectory);
      writeFileSync(pathJoin(checkTlsDirectory, 'key.pem'), checkCertificates.read('server-key.pem'));
      writeFileSync(pathJoin(checkTlsDirectory, 'cert.pem'), checkCertificates.read('server.pem'));
      writeFileSync(pathJoin(checkTlsDirectory, 'ca.pem'), checkCertificates.read('ca.pem'));
      vi.stubEnv('GROUPS_MEMBERSHIP_TLS_DIR', checkTlsDirectory);
      vi.stubEnv(
        'GROUPS_MEMBERSHIP_CHECK_CLIENT_FINGERPRINTS',
        checkCertificates.groupsFingerprint,
      );
      const { server, port } = await startMembership(0);
      const Client = grpc.makeGenericClientConstructor(
        membershipService(),
        'MembershipService',
      );
      const client = new Client(
        '127.0.0.1:' + port,
        grpc.credentials.createSsl(
          checkCertificates.read('ca.pem'),
          checkCertificates.read('groups-key.pem'),
          checkCertificates.read('groups.pem'),
        ),
        { 'grpc.ssl_target_name_override': 'localhost' },
      );
      try {
        const list = (
          rpcClient: grpc.Client,
          groupId: string,
          pageSize: number,
          pageToken = '',
        ) =>
          new Promise<{ userIds: string[]; nextPageToken: string }>((resolve, reject) =>
            (rpcClient as unknown as MemberListRpcClient).ListEligibleGroupMembers(
              { groupId, pageSize, pageToken },
              { deadline: Date.now() + 1200 },
              (err, value) => (err ? reject(err) : resolve(value!)),
            ),
          );
        const check = (userId: string, groupId = group.id) =>
          new Promise<Record<string, unknown>>((resolve, reject) =>
            client.CheckMembership(
              { groupId, userId },
              { deadline: Date.now() + 1200 },
              (err: Error | null, value: Record<string, unknown>) =>
                err ? reject(err) : resolve(value),
            ),
          );
        expect(await check(newOwnerId)).toMatchObject({
          active: true,
          role: 1,
          groupFeaturesAvailable: true,
          currency: 'EUR',
        });
        expect(await check(group.ownerId)).toMatchObject({
          active: true,
          role: 2,
          currency: 'EUR',
        });
        // Read the stored value on each call; neither the region nor a fallback sets currency.
        await db.query('UPDATE groups SET currency=$1 WHERE id=$2', ['USD', group.id]);
        expect(await check(newOwnerId)).toMatchObject({ currency: 'USD' });
        expect(await check(randomUUID())).toMatchObject({
          active: false,
          role: 0,
          groupFeaturesAvailable: false,
        });
        await db.query('UPDATE groups SET is_disabled=true WHERE id=$1', [group.id]);
        expect(await check(newOwnerId)).toMatchObject({
          active: false,
          role: 0,
          groupFeaturesAvailable: false,
        });
        await db.query('UPDATE groups SET is_disabled=false WHERE id=$1', [group.id]);
        await expect(check(newOwnerId, randomUUID())).rejects.toMatchObject({ code: grpc.status.NOT_FOUND });
        await expect(list(client, group.id, 1)).rejects.toMatchObject({
          code: grpc.status.PERMISSION_DENIED,
        });
      } finally {
        client.close();
        server.forceShutdown();
        rmSync(checkTlsDirectory, { recursive: true, force: true });
      }

      const requestMembers = (
        target: MemberListRpcClient,
        groupId: string,
        pageSize: number,
        pageToken = '',
        includeForming = false,
      ) =>
        new Promise<{ userIds: string[]; nextPageToken: string }>((resolve, reject) =>
          target.ListEligibleGroupMembers(
            { groupId, pageSize, pageToken, includeForming },
            { deadline: Date.now() + 1200 },
            (err, value) => (err ? reject(err) : resolve(value!)),
          ),
        );
      const fixtureDirectory = mkdtempSync(pathJoin(tmpdir(), 'circleup-groups-members-'));
        let certificates: ReturnType<typeof localCertificates>;
        try {
          certificates = localCertificates(fixtureDirectory);
        } catch (error) {
          rmSync(fixtureDirectory, { recursive: true, force: true });
          throw error;
        }
      const tlsChannelOptions = {
        'grpc.ssl_target_name_override': 'localhost',
      };
      let mtlsServer: grpc.Server | undefined;
      let mtlsPort: number;
      try {
        writeFileSync(pathJoin(fixtureDirectory, 'key.pem'), certificates.read('server-key.pem'));
        writeFileSync(pathJoin(fixtureDirectory, 'cert.pem'), certificates.read('server.pem'));
        writeFileSync(pathJoin(fixtureDirectory, 'ca.pem'), certificates.read('ca.pem'));
        vi.stubEnv('GROUPS_MEMBERSHIP_TLS_DIR', fixtureDirectory);
        vi.stubEnv(
          'GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS',
          certificates.eventsFingerprint + ',not-a-fingerprint',
        );
        await expect(startMembership(0)).rejects.toThrow(
          'Invalid GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS certificate fingerprint configuration',
        );
        vi.stubEnv(
          'GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS',
          '',
        );
        const emptyAllowlistServer = await startMembership(0);
        const emptyAllowlistClient = new Client(
          '127.0.0.1:' + emptyAllowlistServer.port,
          grpc.credentials.createSsl(
            certificates.read('ca.pem'),
            certificates.read('events-key.pem'),
            certificates.read('events.pem'),
          ),
          tlsChannelOptions,
        ) as unknown as MemberListRpcClient;
        try {
          await expect(
            requestMembers(emptyAllowlistClient, group.id, 1),
          ).rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
        } finally {
          emptyAllowlistClient.close();
          emptyAllowlistServer.server.forceShutdown();
        }
        vi.stubEnv(
          'GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS',
          [
            certificates.eventsFingerprint,
            certificates.notificationsFingerprint,
          ].join(','),
        );
        const membershipServer = await startMembership(0);
        mtlsServer = membershipServer.server;
        mtlsPort = membershipServer.port;
      } catch (error) {
        if (mtlsServer) mtlsServer.forceShutdown();
        rmSync(fixtureDirectory, { recursive: true, force: true });
        throw error;
      }

      const rpcClient = (
        key: Buffer | undefined,
        cert: Buffer | undefined,
      ) =>
        new Client(
          '127.0.0.1:' + mtlsPort,
          grpc.credentials.createSsl(certificates.read('ca.pem'), key, cert),
          tlsChannelOptions,
        ) as unknown as MemberListRpcClient;
      const eventsClient = rpcClient(
        certificates.read('events-key.pem'),
        certificates.read('events.pem'),
      );
      const notificationsClient = rpcClient(
        certificates.read('notifications-key.pem'),
        certificates.read('notifications.pem'),
      );
      const otherClient = rpcClient(
        certificates.read('other-key.pem'),
        certificates.read('other.pem'),
      );
      const noCertificateClient = new Client(
        '127.0.0.1:' + mtlsPort,
        grpc.credentials.createSsl(certificates.read('ca.pem')),
        tlsChannelOptions,
      ) as unknown as ReturnType<typeof rpcClient>;
      try {
        const orderedFixtures = [
          '00000000-0000-4000-8000-000000000101',
          '00000000-0000-4000-8000-000000000103',
        ];
        const leftFixture = '00000000-0000-4000-8000-000000000102';
        const removedFixture = '00000000-0000-4000-8000-000000000104';
        await db.query(
          `INSERT INTO memberships(group_id,user_id,role,status)
           VALUES ($1,$2,'member','active'),($1,$3,'member','left'),
                  ($1,$4,'member','active'),($1,$5,'member','removed')`,
          [group.id, orderedFixtures[0], leftFixture, orderedFixtures[1], removedFixture],
        );

        const pages: string[] = [];
        let nextPageToken = '';
        do {
          const page = await requestMembers(eventsClient, group.id, 1, nextPageToken);
          expect(page.userIds).toHaveLength(1);
          pages.push(page.userIds[0]);
          nextPageToken = page.nextPageToken;
        } while (nextPageToken);
        expect(pages).toEqual(
          [group.ownerId, newOwnerId, ...orderedFixtures].sort(),
        );
        expect(pages).not.toContain(leftFixture);
        expect(pages).not.toContain(removedFixture);
        expect(
          (await requestMembers(notificationsClient, group.id, 1)).userIds,
        ).toEqual([pages[0]]);

        const firstPage = await requestMembers(eventsClient, group.id, 1);
        expect(Object.keys(firstPage).sort()).toEqual([
          'nextPageToken',
          'userIds',
        ]);
        expect(firstPage.nextPageToken).toBeTruthy();
        expect(firstPage.nextPageToken).not.toContain(firstPage.userIds[0]);
        await expect(
          requestMembers(eventsClient, group.id, 0),
        ).rejects.toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
        await expect(
          requestMembers(eventsClient, group.id, 201),
        ).rejects.toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
        await expect(
          requestMembers(eventsClient, '', 1),
        ).rejects.toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
        await expect(
          requestMembers(eventsClient, 'not-a-uuid', 1),
        ).rejects.toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
        await expect(
          requestMembers(eventsClient, group.id, 1, '!'),
        ).rejects.toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
        await expect(
          requestMembers(eventsClient, randomUUID(), 1),
        ).rejects.toMatchObject({ code: grpc.status.NOT_FOUND });
        await expect(
          requestMembers(
            eventsClient,
            randomUUID(),
            1,
            firstPage.nextPageToken,
          ),
        ).rejects.toMatchObject({ code: grpc.status.INVALID_ARGUMENT });

        const { rows: [originalPolicy] } = await db.query(
          "SELECT settings FROM group_scoped_policy WHERE scope='global'",
        );
        await db.query('UPDATE groups SET is_disabled=true WHERE id=$1', [group.id]);
        const disabledPage = await requestMembers(eventsClient, group.id, 1);
        expect(disabledPage.userIds ?? []).toEqual([]);
        expect(disabledPage.nextPageToken ?? '').toBe('');
        const disabledFormingPage = await requestMembers(notificationsClient, group.id, 1, '', true);
        expect(disabledFormingPage.userIds ?? []).toEqual([]);
        expect(disabledFormingPage.nextPageToken ?? '').toBe('');
        await db.query('UPDATE groups SET is_disabled=false WHERE id=$1', [group.id]);
        await db.query(
          `UPDATE group_scoped_policy
           SET settings=jsonb_set(settings,'{groupMin}','100'::jsonb)
           WHERE scope='global'`,
        );
        const formingPage = await requestMembers(eventsClient, group.id, 1);
        expect(formingPage.userIds ?? []).toEqual([]);
        expect(formingPage.nextPageToken ?? '').toBe('');
        const formingFirst = await requestMembers(notificationsClient, group.id, 1, '', true);
        expect(formingFirst.userIds).toHaveLength(1);
        expect(formingFirst.nextPageToken).not.toBe('');
        await expect(
          requestMembers(eventsClient, group.id, 1, formingFirst.nextPageToken, false),
        ).rejects.toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
        const formingSecond = await requestMembers(
          notificationsClient,
          group.id,
          1,
          formingFirst.nextPageToken,
          true,
        );
        expect(formingSecond.userIds).toHaveLength(1);
        expect(formingSecond.userIds[0]).not.toBe(formingFirst.userIds[0]);
        await db.query(
          "UPDATE group_scoped_policy SET settings=$1 WHERE scope='global'",
          [originalPolicy.settings],
        );
        const activeV1 = await requestMembers(eventsClient, group.id, 1, '', false);
        expect(activeV1.nextPageToken).not.toBe('');
        await expect(
          requestMembers(notificationsClient, group.id, 1, activeV1.nextPageToken, true),
        ).rejects.toMatchObject({ code: grpc.status.INVALID_ARGUMENT });

        const failedQuery = vi.spyOn(db, 'query').mockRejectedValueOnce(
          new Error('internal database details'),
        );
        try {
          await expect(requestMembers(eventsClient, group.id, 1)).rejects.toMatchObject({
            code: grpc.status.UNAVAILABLE,
            details: 'Member list unavailable',
          });
        } finally {
          failedQuery.mockRestore();
        }

        await expect(
          requestMembers(otherClient, group.id, 1),
        ).rejects.toMatchObject({ code: grpc.status.PERMISSION_DENIED });
        let noCertificateError: grpc.ServiceError | undefined;
        try {
          await requestMembers(noCertificateClient, group.id, 1);
        } catch (error) {
          noCertificateError = error as grpc.ServiceError;
        }
        expect([
          grpc.status.UNAUTHENTICATED,
          grpc.status.UNAVAILABLE,
        ]).toContain(noCertificateError?.code);
      } finally {
        eventsClient.close();
        notificationsClient.close();
        otherClient.close();
        noCertificateClient.close();
        if (mtlsServer) mtlsServer.forceShutdown();
        rmSync(fixtureDirectory, { recursive: true, force: true });
      }
      await db.query(
        'DELETE FROM memberships WHERE group_id=$1 AND user_id=ANY($2::uuid[])',
        [
          group.id,
          [
            '00000000-0000-4000-8000-000000000101',
            '00000000-0000-4000-8000-000000000102',
            '00000000-0000-4000-8000-000000000103',
            '00000000-0000-4000-8000-000000000104',
          ],
        ],
      );

      expect((await api(1, 'DELETE', path + '/membership')).statusCode).toBe(
        409,
      );
      expect(
        (await api(1, 'PUT', path + '/owner', { newOwnerId })).statusCode,
      ).toBe(200);
      expect((await api(1, 'DELETE', path + '/membership')).statusCode).toBe(
        204,
      );
      expect((await api(1, 'GET', path)).statusCode).toBe(404);
      const next = (
        await api(winner, 'POST', path + '/invites', { channel: 'link' })
      )
        .json()
        .link.split('#')[1];
      expect((await join(1, next)).statusCode).toBe(204);
      expect(
        (await api(winner, 'DELETE', path + '/members/' + group.ownerId))
          .statusCode,
      ).toBe(204);
      expect((await api(1, 'GET', path + '/members')).statusCode).toBe(404);
    } finally {
      await app.close();
      await db.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await db.end();
      vi.unstubAllEnvs();
    }
  },
  20000,
);
