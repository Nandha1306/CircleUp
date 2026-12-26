import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getPool } from './db.js';

export type SchoolExpenseStudent = { userId: string; displayName: string };
export type SchoolExpenseContext = { authorized: boolean; students: SchoolExpenseStudent[] };

/** Query Identity with the Groups workload identity for each authorization decision. */
async function schoolProfiles(userId: string, studentIds?: string[]) {
  const target = process.env.GROUPS_IDENTITY_TARGET;
  const dir = process.env.GROUPS_IDENTITY_TLS_DIR;
  if (!target || !dir) throw new Error('Identity unavailable');

  const read = (name: string) => readFileSync(join(dir, name + '.pem'));
  const definition = loadSync('docs v2/internal.proto')[
    'circleup.internal.v1.ProfileService'
  ] as grpc.ServiceDefinition;
  const Client = grpc.makeGenericClientConstructor(definition, 'ProfileService');
  const client = new Client(target, grpc.credentials.createSsl(read('ca'), read('key'), read('cert')));

  try {
    if (studentIds) {
      const accounts: { id: string; displayName?: string }[] = [];
      for (let offset = 0; offset < studentIds.length; offset += 200) {
        const result = await new Promise<{ accounts?: typeof accounts }>((resolve, reject) => {
          client.ListDisplayNames(
            { userIds: studentIds.slice(offset, offset + 200) },
            { deadline: Date.now() + 1200 },
            (error: grpc.ServiceError | null, response?: { accounts?: typeof accounts }) =>
              error || !response ? reject(error ?? Error()) : resolve(response),
          );
        });
        accounts.push(...(result.accounts ?? []));
      }
      return accounts;
    }

    return await new Promise<boolean>((resolve, reject) => {
      client.CheckTeacher(
        { userId },
        { deadline: Date.now() + 1200 },
        (error: grpc.ServiceError | null, result?: { teacher?: boolean }) =>
          error || typeof result?.teacher !== 'boolean' ? reject(error ?? Error()) : resolve(result.teacher),
      );
    });
  } finally {
    client.close();
  }
}

/** Return only active members who accepted school roster email invitations. */
export async function schoolExpenseContext(groupId: string, userId: string): Promise<SchoolExpenseContext> {
  const denied = { authorized: false, students: [] };
  const { rows: [group] } = await getPool().query(
    `SELECT 1 FROM groups g
     JOIN memberships actor ON actor.group_id=g.id AND actor.user_id=$2 AND actor.status='active'
     CROSS JOIN LATERAL group_effective_policy(g.region,g.organization_id::text) p
     WHERE g.id=$1 AND g.is_school AND NOT g.is_disabled
       AND (SELECT count(*) FROM memberships WHERE group_id=g.id AND status='active')
           >= (p.settings->>'groupMin')::int`,
    [groupId, userId],
  );
  if (!group || (await schoolProfiles(userId)) !== true) return denied;

  // Classes treats any accepted email invitation with an active membership as joined.
  const { rows } = await getPool().query<{ userId: string }>(
    `SELECT DISTINCT m.user_id::text AS "userId"
     FROM group_invites i JOIN memberships m
       ON m.group_id=i.group_id AND m.user_id=i.decided_by AND m.status='active'
     WHERE i.group_id=$1 AND i.channel='email' AND i.recipient IS NOT NULL
       AND i.decision='accept' AND m.user_id<>$2
     ORDER BY "userId"`,
    [groupId, userId],
  );
  const ids = rows.map(row => row.userId);
  const found = await schoolProfiles(userId, ids);
  if (!Array.isArray(found)) throw Error('Identity unavailable');
  const names = new Map(found.map(account => [account.id, account.displayName]));
  return {
    authorized: true,
    students: ids.map(id => ({ userId: id, displayName: names.get(id) || id })),
  };
}
