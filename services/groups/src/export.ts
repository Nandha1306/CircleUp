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

/** One chat message the member wrote. */
export interface ExportedMessage {
  circleName: string;
  body: string;
  createdAt: string;
  photoId?: string;
}

/** When the member last read a circle's chat. */
export interface ExportedChatRead {
  circleName: string;
  readAt: string;
}

/** Everything Groups stores about one signed-in member for download. */
export interface GroupsExport {
  circles: ExportedCircle[];
  joinRequests: ExportedJoinRequest[];
  messages: ExportedMessage[];
  chatReads: ExportedChatRead[];
}

/** Read one member's circle memberships (including left/removed), own join requests, own chat messages and read marks. */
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
    FROM (
      SELECT id, group_id, user_id, status, created_at, expires_at, decided_at
      FROM group_join_approvals
      UNION ALL
      -- Requests made through a circle's shared link.
      SELECT r.id, r.group_id, r.user_id, r.status, r.created_at, l.expires_at, r.decided_at
      FROM group_join_requests r JOIN group_join_links l ON l.id = r.link_id
    ) a
    JOIN groups g ON g.id = a.group_id
    WHERE a.user_id = $1
    ORDER BY a.created_at DESC, a.id DESC`,
    [userId],
  );

  const messagesResult = await db.query<{
    circleName: string;
    body: string;
    createdAt: Date;
    photoId: string | null;
  }>(
    `SELECT g.name AS "circleName", c.body, c.created_at AS "createdAt", c.photo_id AS "photoId"
     FROM group_messages c JOIN groups g ON g.id = c.group_id
     WHERE c.sender_id = $1
     ORDER BY c.seq DESC`,
    [userId],
  );

  const readsResult = await db.query<{ circleName: string; readAt: Date }>(
    `SELECT g.name AS "circleName", r.read_at AS "readAt"
     FROM chat_reads r JOIN groups g ON g.id = r.group_id
     WHERE r.user_id = $1
     ORDER BY r.read_at DESC, g.id DESC`,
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
    messages: messagesResult.rows.map(row => ({
      circleName: row.circleName,
      body: row.body,
      createdAt: row.createdAt.toISOString(),
      ...(row.photoId ? { photoId: row.photoId } : {}),
    })),
    chatReads: readsResult.rows.map(row => ({
      circleName: row.circleName,
      readAt: row.readAt.toISOString(),
    })),
  };
}
