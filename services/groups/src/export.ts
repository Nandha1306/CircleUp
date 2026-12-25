import type { Pool } from 'pg';

/** One circle membership belonging to the member, including past memberships. */
export interface ExportedCircle {
  id: string;
  name: string;
  role: string;
  status: string;
  joinedAt: string;
}

/** One join-approval request made for the member, without who decided it. */
export interface ExportedJoinRequest {
  circleName: string;
  status: string;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
}

/** Everything Groups stores about one signed-in member for download. */
export interface GroupsExport {
  circles: ExportedCircle[];
  joinRequests: ExportedJoinRequest[];
}

/** Read one member's circle memberships (including left/removed) and own join requests. */
export async function memberExport(db: Pool, userId: string): Promise<GroupsExport> {
  const circlesResult = await db.query<{
    id: string;
    name: string;
    role: string;
    status: string;
    joinedAt: Date;
  }>(
    `SELECT
      g.id,
      g.name,
      m.role,
      m.status,
      m.joined_at AS "joinedAt"
    FROM memberships m
    JOIN groups g ON g.id = m.group_id
    WHERE m.user_id = $1
    ORDER BY m.joined_at DESC, g.id DESC`,
    [userId],
  );

  const requestsResult = await db.query<{
    circleName: string;
    status: string;
    createdAt: Date;
    expiresAt: Date;
    decidedAt: Date | null;
  }>(
    `SELECT
      g.name AS "circleName",
      a.status,
      a.created_at AS "createdAt",
      a.expires_at AS "expiresAt",
      a.decided_at AS "decidedAt"
    FROM group_join_approvals a
    JOIN groups g ON g.id = a.group_id
    WHERE a.user_id = $1
    ORDER BY a.created_at DESC, a.id DESC`,
    [userId],
  );

  return {
    circles: circlesResult.rows.map(row => ({
      id: row.id,
      name: row.name,
      role: row.role,
      status: row.status,
      joinedAt: row.joinedAt.toISOString(),
    })),
    joinRequests: requestsResult.rows.map(row => ({
      circleName: row.circleName,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    })),
  };
}
