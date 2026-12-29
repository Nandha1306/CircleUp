import type { FastifyInstance, FastifyRequest } from 'fastify';
import { getPool } from './db.js';
import type { Account } from './eligibility.js';
import { fail } from './joining.js';
import { createRosterGroup } from './repositories/roster.repository.js';

/** Allowed progress states for one invited student in a school class. */
type StudentStatus =
  | 'invited'
  | 'expired'
  | 'declined'
  | 'joined'
  | 'waiting_for_parent'
  | 'left';

interface ClassRow {
  id: string;
  name: string;
  status: string;
  memberCount: number;
}

interface StudentRow {
  groupId: string;
  email: string;
  userId: string | null;
  status: StudentStatus;
}

/** Routes for creating classes from email rosters and viewing student join progress. */
export function classRoutes(
  app: FastifyInstance,
  options: {
    actor(request: FastifyRequest): { id: string; email: string };
    teacher(userId: string): Promise<boolean>;
    names(userIds: string[]): Promise<Account[]>;
    region(userId: string): Promise<string>;
  },
): void {
  app.post<{ Body: { name: string; roster: string } }>(
    '/v1/groups/roster',
    {
      schema: {
        body: {
          type: 'object',
          required: ['name', 'roster'],
          additionalProperties: false,
          properties: {
            name: { type: 'string', minLength: 1, maxLength: 100 },
            roster: { type: 'string', minLength: 1, maxLength: 30000 },
          },
        },
      },
    },
    async (request, reply) => {
      if (!request.body.name.trim()) {
        return reply.code(400).send({ message: 'Group name cannot be empty' });
      }

      const user = options.actor(request);
      // Ask Identity on every request so a teacher grant or removal takes effect immediately.
      const school = await options.teacher(user.id);
      const region = await options.region(user.id);
      const result = await createRosterGroup(request.body.name, request.body.roster, user, region, school);

      return reply.header('Cache-Control', 'no-store').code(201).send(result);
    },
  );

  app.get('/v1/groups/classes', async request => {
    const user = options.actor(request);

    if (!(await options.teacher(user.id))) fail(403);

    // Match listGroups status and memberCount semantics while restricting to school classes I own.
    const { rows: classes } = await getPool().query<ClassRow>(
      `SELECT
        g.id,
        g.name,
        CASE
          WHEN g.is_disabled THEN 'disabled'
          WHEN COUNT(m.user_id) >= (SELECT (settings->>'groupMin')::int FROM group_effective_policy(g.region,g.organization_id::text)) THEN 'active'
          ELSE 'forming'
        END AS status,
        COUNT(m.user_id)::int AS "memberCount"
       FROM groups g
       JOIN memberships owner
         ON owner.group_id = g.id
         AND owner.role = 'owner'
         AND owner.status = 'active'
       JOIN memberships m
         ON m.group_id = g.id
         AND m.status = 'active'
       WHERE g.is_school
         AND NOT g.is_disabled
         AND owner.user_id = $1
       GROUP BY g.id, owner.user_id
       ORDER BY g.created_at DESC, g.id DESC
       LIMIT 50`,
      [user.id],
    );

    if (!classes.length) return { items: [] };

    const groupIds = classes.map(schoolClass => schoolClass.id);

    const { rows: students } = await getPool().query<StudentRow>(
      `WITH latest_invite AS (
        SELECT DISTINCT ON (i.group_id, i.recipient)
          i.group_id,
          i.recipient AS email,
          i.expires_at,
          i.decision,
          i.decided_by
        FROM group_invites i
        WHERE i.group_id = ANY($1::uuid[])
          AND i.channel = 'email'
          AND i.recipient IS NOT NULL
        ORDER BY i.group_id, i.recipient, i.expires_at DESC, i.id DESC
      ),
      active_member AS (
        -- An active membership from any accepted invite for this recipient always wins.
        SELECT DISTINCT ON (i.group_id, i.recipient)
          i.group_id,
          i.recipient AS email,
          m.user_id
        FROM group_invites i
        JOIN memberships m
          ON m.group_id = i.group_id
          AND m.user_id = i.decided_by
          AND m.status = 'active'
        WHERE i.group_id = ANY($1::uuid[])
          AND i.channel = 'email'
          AND i.decision = 'accept'
        ORDER BY i.group_id, i.recipient, m.joined_at DESC, m.user_id DESC
      ),
      latest_approval AS (
        SELECT DISTINCT ON (a.group_id, a.user_id)
          a.group_id,
          a.user_id,
          a.status,
          a.created_at,
          a.expires_at
        FROM group_join_approvals a
        WHERE a.group_id = ANY($1::uuid[])
        ORDER BY a.group_id, a.user_id, a.created_at DESC, a.id DESC
      )
      SELECT
        li.group_id AS "groupId",
        li.email,
        am.user_id AS "userId",
        CASE
          WHEN am.user_id IS NOT NULL THEN 'joined'
          WHEN li.decision IS NULL AND li.expires_at > now() THEN 'invited'
          WHEN li.decision IS NULL THEN 'expired'
          WHEN li.decision = 'decline' THEN 'declined'
          WHEN la.status = 'pending' AND la.expires_at > now() THEN 'waiting_for_parent'
          WHEN la.status = 'declined'
            AND (lm.user_id IS NULL OR la.created_at >= lm.updated_at) THEN 'declined'
          WHEN (la.status = 'expired' OR (la.status = 'pending' AND la.expires_at <= now()))
            AND (lm.user_id IS NULL OR la.created_at >= lm.updated_at) THEN 'expired'
          WHEN lm.user_id IS NOT NULL THEN 'left'
          ELSE 'expired'
        END AS status
      FROM latest_invite li
      LEFT JOIN active_member am
        ON am.group_id = li.group_id
        AND am.email = li.email
      LEFT JOIN memberships lm
        ON li.decision = 'accept'
        AND lm.group_id = li.group_id
        AND lm.user_id = li.decided_by
      LEFT JOIN latest_approval la
        ON li.decision = 'accept'
        AND la.group_id = li.group_id
        AND la.user_id = li.decided_by
      ORDER BY li.group_id, li.email`,
      [groupIds],
    );

    const joinedIds = [
      ...new Set(
        students
          .filter(student => student.status === 'joined' && student.userId)
          .map(student => student.userId!),
      ),
    ];

    const displayNames = new Map<string, string>();

    if (joinedIds.length) {
      let failed = false;
      const found = await options.names(joinedIds).catch(() => {
        failed = true;
        return [];
      });

      for (const account of found) {
        if (account.displayName) displayNames.set(account.id, account.displayName);
      }

      if (failed || joinedIds.some(id => !displayNames.has(id))) {
        request.log.warn('Student display names unavailable; omitting names');
      }
    }

    const studentsByGroup = new Map<
      string,
      { email: string; displayName?: string; status: StudentStatus }[]
    >();

    for (const student of students) {
      const list = studentsByGroup.get(student.groupId) ?? [];
      const displayName =
        student.status === 'joined' && student.userId
          ? displayNames.get(student.userId)
          : undefined;

      // Copy only public class fields so internal user ids never leave this route.
      list.push({
        email: student.email,
        ...(displayName ? { displayName } : {}),
        status: student.status,
      });

      studentsByGroup.set(student.groupId, list);
    }

    return {
      items: classes.map(schoolClass => ({
        id: schoolClass.id,
        name: schoolClass.name,
        status: schoolClass.status,
        memberCount: schoolClass.memberCount,
        students: studentsByGroup.get(schoolClass.id) ?? [],
      })),
    };
  });
}
