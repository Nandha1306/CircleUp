import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ArrivalChecks } from '../services/notifications/src/arrival-checks.js';
import { ArrivalConsumer } from '../services/notifications/src/arrival-consumer.js';
import { closePool } from '../services/notifications/src/db.js';
import { EligibleMembersGrpc } from '../services/notifications/src/eligible-members-grpc.js';
import { ReminderMembership } from '../services/notifications/src/reminder-membership.js';
import { completeEnvironment } from './helpers/a05-complete.js';

// Uses the same databases and Valkey settings as tests/a05-complete.test.ts, plus an empty inbox database.
const inboxUrl = process.env.ARRIVAL_LIVE_DATABASE_URL;

describe.skipIf(!inboxUrl)('arrival alerts from a shared position to the inbox', () => {
  let env: Awaited<ReturnType<typeof completeEnvironment>>;
  let inbox: pg.Pool;
  let members: EligibleMembersGrpc;
  let checks: ArrivalChecks;
  let consumer: ArrivalConsumer;

  beforeAll(async () => {
    env = await completeEnvironment();
    inbox = new pg.Pool({ connectionString: inboxUrl });
    const directory = 'services/notifications/migrations';

    for (const file of readdirSync(directory).filter(file => file.endsWith('.sql')).sort()) {
      await inbox.query(readFileSync(join(directory, file), 'utf8'));
    }

    // Groups has opened its own pool by now, so this only affects Notifications.
    vi.stubEnv('DATABASE_URL', inboxUrl!);
    members = new EligibleMembersGrpc({
      address: 'localhost:' + env.membershipPort,
      caPath: join(env.notificationTls, 'ca.pem'),
      certPath: join(env.notificationTls, 'cert.pem'),
      keyPath: join(env.notificationTls, 'key.pem'),
    });
    checks = new ArrivalChecks({
      location: 'localhost:' + env.arrivalRpcPort,
      groups: 'localhost:' + env.membershipPort,
      identity: process.env.MEMBER_IDENTITY_TARGET!,
      tlsDirectory: env.notificationTls,
      identityTlsDirectory: env.memberTls,
    });
    consumer = new ArrivalConsumer(
      process.env.EVENTS_VALKEY_URL!, (group, causedBy) => members.currentMembers(group, causedBy), checks,
    );
  }, 60_000);

  afterAll(async () => {
    consumer?.close();
    checks?.close();
    members?.close();
    await closePool();
    await inbox?.end();
    await env?.close();
  }, 30_000);

  /** Create a circle where Ana shares and reaches a pin she agreed to announce. */
  async function arrive() {
    const [ana, ben, cam] = [await env.nativeLogin(), await env.nativeLogin(), await env.nativeLogin()];
    const group = (await env.api(ana, env.urls.groups, '/v1/groups', 'POST', { name: 'Arrivals' })).body;

    for (const member of [ben, cam]) {
      const invite = await env.api(ana, env.urls.groups, `/v1/groups/${group.id}/invites`, 'POST',
        { channel: 'email', email: member.identity!.email });
      const joined = await env.api(member, env.urls.groups, '/v1/groups/invites/response', 'POST',
        { decision: 'accept' }, invite.body.link);
      expect(joined.status, JSON.stringify(joined.body)).toBe(204);
    }

    const base = `/v1/groups/${group.id}/location`;
    const position = { latitude: 12.97, longitude: 77.59 };
    const pin = await env.api(ana, env.urls.location, base + '/pins', 'POST',
      { ...position, label: 'Gate' });
    expect(pin.status, JSON.stringify(pin.body)).toBe(201);
    const share = await env.api(ana, env.urls.location, base + '/shares', 'POST',
      { durationSeconds: 900, arrivalAlert: { pinId: pin.body.id, consent: true } });
    expect(share.status, JSON.stringify(share.body)).toBe(201);
    const point = await env.api(ana, env.urls.location, `${base}/shares/${share.body.id}/point`, 'PUT',
      { ...position, capturedAt: new Date().toISOString(), accuracyMeters: 5, sequence: 1 });
    expect(point.status, JSON.stringify(point.body)).toBeLessThan(300);

    return { ana, ben, cam, groupId: group.id as string, stop: () =>
      env.api(ana, env.urls.location, `${base}/shares/${share.body.id}`, 'DELETE') };
  }

  /** Who received an arrival for this circle. */
  const received = async (groupId: string) =>
    (await inbox.query(
      "SELECT user_id FROM notifications WHERE kind='location_arrival' AND group_id=$1 ORDER BY user_id", [groupId],
    )).rows.map(row => row.user_id as string);

  it('tells each other member once, and nobody who muted the circle', async () => {
    const { ana, ben, cam, groupId } = await arrive();
    await inbox.query(
      'INSERT INTO notification_preferences(user_id,muted_group_ids) VALUES ($1,ARRAY[$2]::uuid[])',
      [cam.identity!.userId, groupId],
    );

    await vi.waitFor(async () => {
      await consumer.tick();
      expect(await received(groupId)).toEqual([ben.identity!.userId]);
    }, { timeout: 15_000, interval: 200 });
    await consumer.tick();
    expect(await received(groupId)).toEqual([ben.identity!.userId]);
    expect(await received(groupId)).not.toContain(ana.identity!.userId);
  }, 40_000);

  it('keeps a blocked person out of the inbox without telling them', async () => {
    const { ana, ben, cam, groupId } = await arrive();
    const outsider = await env.nativeLogin();
    const block = (who: typeof ana, other: typeof ana, method = 'PUT') =>
      env.api(who, env.urls.groups, '/v1/groups/blocks/' + other.identity!.userId, method);

    expect((await block(ben, ana)).status).toBe(204);
    expect((await block(ben, ana)).status).toBe(204);
    expect((await block(ben, ben)).status).toBe(400);
    expect((await block(ben, outsider)).status).toBe(404);
    expect((await env.api(ben, env.urls.groups, '/v1/groups/blocks')).body.items)
      .toEqual([{ userId: ana.identity!.userId }]);
    // Ana sees nothing, and both are still in the circle.
    expect((await env.api(ana, env.urls.groups, '/v1/groups/blocks')).body.items).toEqual([]);
    expect((await env.api(ana, env.urls.groups, `/v1/groups/${groupId}/members`)).body.items).toHaveLength(3);

    await vi.waitFor(async () => {
      await consumer.tick();
      expect(await received(groupId)).toEqual([cam.identity!.userId]);
    }, { timeout: 15_000, interval: 200 });

    const reminders = new ReminderMembership('localhost:' + env.membershipPort, env.notificationTls);
    try {
      expect(await reminders.canDeliver(groupId, ana.identity!.userId, ben.identity!.userId)).toBe(false);
      // Only the blocker is spared; Ben may still remind Ana.
      expect(await reminders.canDeliver(groupId, ben.identity!.userId, ana.identity!.userId)).toBe(true);
      expect((await block(ben, ana, 'DELETE')).status).toBe(204);
      expect(await reminders.canDeliver(groupId, ana.identity!.userId, ben.identity!.userId)).toBe(true);
    } finally {
      reminders.close();
    }
  }, 40_000);

  it('lets a member download their data from every service the launcher starts', async () => {
    const ana = await env.nativeLogin();

    for (const [origin, path] of [
      [env.urls.identity, '/v1/auth/export'],
      [env.urls.groups, '/v1/groups/export'],
      [env.urls.location, '/v1/location/export'],
    ]) {
      const response = await env.trustedFetch(origin + path, {
        headers: { Authorization: 'Bearer ' + (await ana.access()), 'X-CircleUp-Client': 'mobile' },
      });
      expect(response.status, path).toBe(200);
    }
  }, 20_000);

  it('skips a suspended member and says nothing once sharing has stopped', async () => {
    const first = await arrive();
    await env.identityPool.query('UPDATE identity.accounts SET suspended=true WHERE id=$1', [
      first.ben.identity!.userId,
    ]);
    const second = await arrive();
    expect((await second.stop()).status).toBeLessThan(300);

    await vi.waitFor(async () => {
      await consumer.tick();
      expect(await received(first.groupId)).toEqual([first.cam.identity!.userId]);
    }, { timeout: 15_000, interval: 200 });
    // The later event was read in the same stream order, so one more pass settles it.
    await new Promise(resolve => setTimeout(resolve, 500));
    await consumer.tick();
    expect(await received(second.groupId)).toEqual([]);
    expect(await checks.isCurrent({ data: { groupId: randomUUID(), shareId: randomUUID(),
      alertId: randomUUID(), arrivedUserId: randomUUID() }, id: randomUUID() } as never, randomUUID())).toBe(false);
  }, 40_000);
});
