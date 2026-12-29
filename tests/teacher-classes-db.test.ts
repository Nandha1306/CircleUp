import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import Fastify from 'fastify';
import pg from 'pg';
import { expect, it, vi } from 'vitest';

it.skipIf(!process.env.GROUPS_TEST_URL)(
  'tracks school roster classes and student statuses without exposing private fields',
  async () => {
    const schema = 'classes_' + randomUUID().replaceAll('-', '');
    const url = new URL(process.env.GROUPS_TEST_URL!);
    url.searchParams.set('options', '-c search_path=' + schema);
    const admin = new pg.Pool({ connectionString: process.env.GROUPS_TEST_URL });
    vi.stubEnv('DATABASE_URL', url.href);
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('MEMBER_JWT_PUBLIC_KEY_FILE', '');
    vi.stubEnv('GROUP_EVENTS_ENABLED', '1');
    vi.resetModules();

    const { getPool } = await import('../services/groups/src/db.js');
    const db = getPool();

    try {
      await admin.query('CREATE SCHEMA ' + schema);
      const folder = 'services/groups/migrations/';

      for (const file of readdirSync(folder).filter(f => f.endsWith('.sql')).sort()) {
        await db.query(readFileSync(folder + file, 'utf8'));
      }

      const { createService } = await import('../packages/server/index.js');
      const { register } = await import('../services/groups/src/routes.js');
      const { classRoutes } = await import('../services/groups/src/classes.js');

      const app = createService('groups', register);
      const otherTeacherApp = Fastify();
      const failingNamesApp = Fastify();
      const teacherOneId = '11111111-1111-4111-8111-111111111111';
      const teacherTwoId = randomUUID();

      classRoutes(otherTeacherApp, {
        actor: () => ({ id: teacherTwoId, email: 'teacher2@example.org' }),
        teacher: async () => true,
        region: async () => 'IN',
        names: async ids => ids.map(id => ({ id, displayName: 'Teacher 2 lookup' })),
      });

      classRoutes(failingNamesApp, {
        actor: () => ({ id: teacherOneId, email: 'user1@example.test' }),
        teacher: async () => true,
        region: async () => 'IN',
        names: async () => {
          throw new Error('Identity offline');
        },
      });

      try {
        const teacherHeaders = { authorization: 'Bearer local-1' };
        const memberHeaders = { authorization: 'Bearer local-2' };

        // A non-teacher's roster creates an ordinary circle and cannot read /classes.
        const ordinary = await app.inject({
          method: 'POST',
          url: '/v1/groups/roster',
          headers: memberHeaders,
          payload: { name: 'Book club', roster: 'friend@example.org' },
        });
        expect(ordinary.statusCode).toBe(201);

        const ordinaryFlag = await db.query<{ is_school: boolean }>(
          'SELECT is_school FROM groups WHERE id=$1',
          [ordinary.json().group.id],
        );
        expect(ordinaryFlag.rows[0]?.is_school).toBe(false);
        expect(
          (await app.inject({ method: 'GET', url: '/v1/groups/classes', headers: memberHeaders }))
            .statusCode,
        ).toBe(403);

        // A teacher's roster creates a school class.
        const roster = [
          'invited@example.org',
          'expired@example.org',
          'declined@example.org',
          'joined@example.org',
          'waiting@example.org',
          'parent-declined@example.org',
          'parent-expired@example.org',
          'left@example.org',
          'reinvited@example.org',
        ].join(',');

        const created = await app.inject({
          method: 'POST',
          url: '/v1/groups/roster',
          headers: teacherHeaders,
          payload: { name: 'Class A', roster },
        });
        expect(created.statusCode).toBe(201);
        const classId = created.json().group.id as string;

        const schoolFlag = await db.query<{ is_school: boolean }>(
          'SELECT is_school FROM groups WHERE id=$1',
          [classId],
        );
        expect(schoolFlag.rows[0]?.is_school).toBe(true);

        const joinedUserId = randomUUID();
        const waitingUserId = randomUUID();
        const parentDeclinedUserId = randomUUID();
        const parentExpiredUserId = randomUUID();
        const leftUserId = randomUUID();

        // expired@example.org: unanswered and expired.
        await db.query(
          "UPDATE group_invites SET expires_at=now()-interval '1 hour' WHERE group_id=$1 AND recipient=$2",
          [classId, 'expired@example.org'],
        );

        // declined@example.org: declined invitation.
        await db.query(
          "UPDATE group_invites SET decision='decline',decided_by=$3 WHERE group_id=$1 AND recipient=$2",
          [classId, 'declined@example.org', randomUUID()],
        );

        // joined@example.org: earlier accepted invite with active membership beats newer declined invite.
        await db.query(
          "UPDATE group_invites SET decision='accept',decided_by=$3 WHERE group_id=$1 AND recipient=$2",
          [classId, 'joined@example.org', joinedUserId],
        );
        await db.query(
          "INSERT INTO memberships(group_id,user_id,role,status) VALUES($1,$2,'member','active')",
          [classId, joinedUserId],
        );
        await db.query(
          `INSERT INTO group_invites(group_id,channel,recipient,token_hash,expires_at,decision,decided_by)
           VALUES($1,'email',$2,$3,now()+interval '2 days','decline',$4)`,
          [classId, 'joined@example.org', randomBytes(32).toString('hex'), randomUUID()],
        );

        // waiting@example.org: accepted, latest parent request is pending and unexpired.
        await db.query(
          "UPDATE group_invites SET decision='accept',decided_by=$3 WHERE group_id=$1 AND recipient=$2",
          [classId, 'waiting@example.org', waitingUserId],
        );
        await db.query(
          "INSERT INTO group_join_approvals(group_id,user_id,status,expires_at) VALUES($1,$2,'pending',now()+interval '1 day')",
          [classId, waitingUserId],
        );

        // parent-declined@example.org: accepted, latest parent request declined.
        await db.query(
          "UPDATE group_invites SET decision='accept',decided_by=$3 WHERE group_id=$1 AND recipient=$2",
          [classId, 'parent-declined@example.org', parentDeclinedUserId],
        );
        await db.query(
          `INSERT INTO group_join_approvals(group_id,user_id,status,decided_by,decided_at)
           VALUES($1,$2,'declined',$3,now())`,
          [classId, parentDeclinedUserId, randomUUID()],
        );

        // parent-expired@example.org: accepted, parent request expired.
        await db.query(
          "UPDATE group_invites SET decision='accept',decided_by=$3 WHERE group_id=$1 AND recipient=$2",
          [classId, 'parent-expired@example.org', parentExpiredUserId],
        );
        await db.query(
          "INSERT INTO group_join_approvals(group_id,user_id,status,expires_at) VALUES($1,$2,'pending',now()-interval '1 hour')",
          [classId, parentExpiredUserId],
        );

        // left@example.org: accepted, membership exists but is not active.
        await db.query(
          "UPDATE group_invites SET decision='accept',decided_by=$3 WHERE group_id=$1 AND recipient=$2",
          [classId, 'left@example.org', leftUserId],
        );
        await db.query(
          "INSERT INTO memberships(group_id,user_id,role,status) VALUES($1,$2,'member','left')",
          [classId, leftUserId],
        );

        // reinvited@example.org: old expired invite plus newer active invite should appear once as invited.
        await db.query(
          "UPDATE group_invites SET expires_at=now()-interval '2 hours' WHERE group_id=$1 AND recipient=$2",
          [classId, 'reinvited@example.org'],
        );
        await db.query(
          `INSERT INTO group_invites(group_id,channel,recipient,token_hash,expires_at)
           VALUES($1,'email',$2,$3,now()+interval '2 days')`,
          [classId, 'reinvited@example.org', randomBytes(32).toString('hex')],
        );

        const response = await app.inject({
          method: 'GET',
          url: '/v1/groups/classes',
          headers: teacherHeaders,
        });

        expect(response.statusCode).toBe(200);
        expect(response.headers['cache-control']).toBe('private, no-cache');

        const body = response.json();
        expect(body.items).toHaveLength(1);
        expect(body.items[0]).toMatchObject({
          id: classId,
          name: 'Class A',
          memberCount: 2,
        });
        expect(body.items[0].students).toEqual([
          { email: 'declined@example.org', status: 'declined' },
          { email: 'expired@example.org', status: 'expired' },
          { email: 'invited@example.org', status: 'invited' },
          {
            email: 'joined@example.org',
            displayName: 'User ' + joinedUserId[0],
            status: 'joined',
          },
          { email: 'left@example.org', status: 'left' },
          { email: 'parent-declined@example.org', status: 'declined' },
          { email: 'parent-expired@example.org', status: 'expired' },
          { email: 'reinvited@example.org', status: 'invited' },
          { email: 'waiting@example.org', status: 'waiting_for_parent' },
        ]);

        // The student list above is exact, so also fix the class fields and rule out account ids.
        expect(Object.keys(body.items[0]).sort()).toEqual([
          'id', 'memberCount', 'name', 'status', 'students',
        ]);
        const serialized = JSON.stringify(body);

        for (const forbidden of [
          joinedUserId,
          waitingUserId,
          parentDeclinedUserId,
          parentExpiredUserId,
          leftUserId,
        ]) {
          expect(serialized).not.toContain(forbidden);
        }

        // Another teacher cannot see teacher one's class.
        const other = await otherTeacherApp.inject({ method: 'GET', url: '/v1/groups/classes' });
        expect(other.statusCode).toBe(200);
        expect(other.json()).toEqual({ items: [] });

        // Name lookup failures omit displayName while keeping the class list available.
        const withoutNames = await failingNamesApp.inject({
          method: 'GET',
          url: '/v1/groups/classes',
        });
        expect(withoutNames.statusCode).toBe(200);
        const joinedEntry = withoutNames
          .json()
          .items[0].students.find((s: { email: string }) => s.email === 'joined@example.org');
        expect(joinedEntry).toEqual({ email: 'joined@example.org', status: 'joined' });
      } finally {
        await failingNamesApp.close();
        await otherTeacherApp.close();
        await app.close();
      }
    } finally {
      await db.end();
      await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await admin.end();
      vi.unstubAllEnvs();
    }
  },
  20000,
);
