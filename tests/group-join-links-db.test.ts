import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { getPool } from '../services/groups/src/db.js';
import { register } from '../services/groups/src/routes.js';
import { createService } from '../packages/server/index.js';

it.skipIf(!process.env.GROUPS_TEST_URL)('shares one link per circle, with owner and age checks', async () => {
  const schema = 'test_' + randomUUID().replaceAll('-', '');
  const url = new URL(process.env.GROUPS_TEST_URL!);
  url.searchParams.set('options', '-c search_path=' + schema);
  vi.stubEnv('DATABASE_URL', url.href);
  vi.stubEnv('CIRCLEUP_LOCAL', '1');
  const app = createService('groups', register);
  const db = getPool();
  let schemaCreated = false;

  /** One request as demo user 1-4; user 4 is a 17-year-old with a parent, user 3. */
  const api = async (
    user: number,
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    payload?: object,
    token?: string,
  ) => {
    const response = await app.inject({
      method,
      url: '/v1/groups' + path,
      headers: { authorization: 'Bearer local-' + user, ...(token ? { 'invite-token': token } : {}) },
      payload,
    });

    return { status: response.statusCode, body: response.body ? response.json() : undefined };
  };

  try {
    await db.query('CREATE SCHEMA ' + schema);
    schemaCreated = true;
    for (const file of readdirSync('services/groups/migrations').sort()) {
      await db.query(readFileSync('services/groups/migrations/' + file, 'utf8'));
    }

    // Two people make a working circle once the default minimum is 2.
    const circle = (await api(1, 'POST', '', { name: 'Friends' })).body;
    const base = '/' + circle.id;
    const newLink = async (body?: object) =>
      (await api(1, 'POST', base + '/join-link', body)).body.link.split('#g_')[1] as string;
    const join = (user: number, token: string) => api(user, 'POST', '/join-link/join', undefined, token);
    const newLinkFor = async (groupPath: string, body?: object) =>
      (await api(1, 'POST', groupPath + '/join-link', body)).body.link.split('#g_')[1] as string;

    const first = await newLink();
    const token = await newLink();
    expect((await join(2, first)).status).toBe(404);
    expect((await api(2, 'POST', '/join-link/preview', undefined, token)).body).toMatchObject({
      groupName: 'Friends',
      needsApproval: true,
    });

    // Approval: asking twice makes one request, and only the owner can answer it.
    expect((await join(2, token)).body).toEqual({ status: 'waiting_for_owner', groupId: circle.id });
    expect((await join(2, token)).status).toBe(202);
    expect((await api(2, 'GET', base + '/join-requests')).status).toBe(404);
    const [waiting] = (await api(1, 'GET', base + '/join-requests')).body.items;
    expect(waiting.displayName).toBe('User 2');
    expect((await api(1, 'GET', base + '/join-link')).body.link).toMatchObject({ useCount: 1 });

    for (let tap = 0; tap < 2; tap++) {
      expect((await api(1, 'POST', `${base}/join-requests/${waiting.id}`, { decision: 'approve' })).status).toBe(204);
    }
    expect((await api(1, 'GET', '')).body.items[0]).toMatchObject({ memberCount: 2, status: 'active' });
    expect((await join(2, token)).body).toEqual({ status: 'joined', groupId: circle.id });
    expect((await api(2, 'POST', base + '/join-link')).status).toBe(403);

    // The owner opening a personal invitation cannot use it up.
    const invite = (await api(1, 'POST', base + '/invites', { channel: 'link' })).body;
    expect((await api(1, 'POST', '/invites/response', { decision: 'decline' }, invite.link.split('#')[1])).status).toBe(409);

    // Adults only by default; once teens may join, one still needs their parent.
    const adultsOnly = await newLink({ needsApproval: false });
    expect((await join(4, adultsOnly)).status).toBe(403);
    await db.query(`UPDATE group_scoped_policy SET settings=jsonb_set(settings,'{joinAgeMin}','13')`);
    const open = await newLink({ needsApproval: false });
    expect((await join(4, open)).body).toEqual({ status: 'waiting_for_parent', groupId: circle.id });
    expect((await join(3, open)).body).toEqual({ status: 'joined', groupId: circle.id });

    // A removed member cannot come back through the shared link.
    const second = '33333333-3333-4333-8333-333333333333';
    expect((await api(1, 'DELETE', `${base}/members/${second}`)).status).toBe(204);
    expect((await join(3, open)).status).toBe(403);

    await db.query('UPDATE group_join_links SET expires_at=now() WHERE revoked_at IS NULL');
    expect((await join(3, open)).status).toBe(404);
    const last = await newLink();
    expect((await api(1, 'DELETE', base + '/join-link')).status).toBe(204);
    expect((await join(3, last)).status).toBe(404);

    // Only the owner renames or deletes; a deleted circle leaves every list.
    expect((await api(2, 'PATCH', base, { name: 'Mine now' })).status).toBe(403);
    expect((await api(1, 'PATCH', base, { name: '  ' })).status).toBe(400);
    expect((await api(1, 'PATCH', base, { name: ' Weekend ' })).status).toBe(204);
    expect((await api(2, 'GET', base)).body.name).toBe('Weekend');
    expect((await api(2, 'DELETE', base)).status).toBe(403);
    expect((await api(1, 'DELETE', base)).status).toBe(204);
    expect((await api(2, 'GET', '')).body.items).toEqual([]);
    expect((await api(2, 'GET', base + '/members')).status).toBe(404);
    expect((await join(3, last)).status).toBe(404);

    // A circle link serializes two people competing for its last seat.
    const seatCircle = (await api(1, 'POST', '', { name: 'Last seat' })).body;
    const seatBase = '/' + seatCircle.id;
    await db.query("UPDATE group_scoped_policy SET settings=jsonb_set(settings,'{groupMax}','2') WHERE scope='global'");
    const seatToken = await newLinkFor(seatBase, { needsApproval: false });
    const seatJoins = await Promise.all([join(2, seatToken), join(3, seatToken)]);
    expect(seatJoins.map(answer => answer.status).sort()).toEqual([200, 409]);

    // Owner approval repeats the safety checks after the request was created.
    const approvalCircle = (await api(1, 'POST', '', { name: 'Approval checks' })).body;
    const approvalBase = '/' + approvalCircle.id;
    const approvalToken = await newLinkFor(approvalBase);
    expect((await join(2, approvalToken)).status).toBe(202);
    expect((await join(3, approvalToken)).status).toBe(202);
    const pending = (await api(1, 'GET', approvalBase + '/join-requests')).body.items;
    expect((await api(2, 'POST', `${approvalBase}/join-requests/${pending[0].id}`, { decision: 'approve' })).status)
      .toBe(404);
    await db.query(
      `INSERT INTO memberships(group_id,user_id,role,status)
       VALUES($1,'33333333-3333-4333-8333-333333333333','member','removed')`,
      [approvalCircle.id],
    );
    const removedRequest = pending.find((request: { userId: string }) =>
      request.userId === '33333333-3333-4333-8333-333333333333');
    expect((await api(1, 'POST', `${approvalBase}/join-requests/${removedRequest.id}`, { decision: 'approve' })).status)
      .toBe(403);
    await db.query("UPDATE group_scoped_policy SET settings=jsonb_set(settings,'{groupMax}','2') WHERE scope='global'");
    await db.query(
      `INSERT INTO memberships(group_id,user_id,role)
       VALUES($1,'55555555-5555-4555-8555-555555555555','member')`,
      [approvalCircle.id],
    );
    const activeRequest = pending.find((request: { userId: string }) =>
      request.userId === '22222222-2222-4222-8222-222222222222');
    expect((await api(1, 'POST', `${approvalBase}/join-requests/${activeRequest.id}`, { decision: 'approve' })).status)
      .toBe(409);

    // The request cap is checked before a new waiting request is saved.
    const capCircle = (await api(1, 'POST', '', { name: 'Request cap' })).body;
    const capBase = '/' + capCircle.id;
    await db.query("UPDATE group_scoped_policy SET settings=jsonb_set(settings,'{groupMax}','20') WHERE scope='global'");
    const capToken = await newLinkFor(capBase);
    await db.query(
      `INSERT INTO group_join_requests(group_id,user_id,link_id)
       SELECT $1,('40000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,
              (SELECT id FROM group_join_links WHERE group_id=$1 AND revoked_at IS NULL)
       FROM generate_series(1,100) AS n`,
      [capCircle.id],
    );
    expect((await join(4, capToken)).status).toBe(409);

    const schoolCircle = (await api(1, 'POST', '', { name: 'School circle' })).body;
    const schoolToken = await newLinkFor('/' + schoolCircle.id);
    await db.query('UPDATE groups SET is_school=true WHERE id=$1', [schoolCircle.id]);
    expect((await api(2, 'POST', '/join-link/preview', undefined, schoolToken)).status).toBe(404);
    expect((await join(2, schoolToken)).status).toBe(404);
  } finally {
    await app.close();
    if (schemaCreated) await db.query('DROP SCHEMA ' + schema + ' CASCADE');
    await db.end();
    vi.unstubAllEnvs();
  }
}, 30_000);
