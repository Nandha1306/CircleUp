import type { Pool } from 'pg';

/** One call involving the member, without other participants' user ids. */
export interface ExportedCall {
  id: string;
  circleId: string;
  mode: string;
  status: string;
  oneToOne: boolean;
  startedByMe: boolean;
  createdAt: string;
  endedAt: string | null;
  joinedAt: string | null;
  leftAt: string | null;
  declinedAt: string | null;
}

/** Everything Calls stores about one signed-in member for download. */
export interface CallsExport {
  calls: ExportedCall[];
}

/** Read calls this member started, joined, declined or was called in one-to-one. */
export async function memberExport(db: Pool, userId: string): Promise<CallsExport> {
  const result = await db.query<{
    id: string;
    circleId: string;
    mode: string;
    status: string;
    oneToOne: boolean;
    startedByMe: boolean;
    createdAt: Date;
    endedAt: Date | null;
    joinedAt: Date | null;
    leftAt: Date | null;
    declinedAt: Date | null;
  }>(
    `SELECT
      c.id,
      c.group_id AS "circleId",
      c.mode,
      c.status,
      (c.callee_id IS NOT NULL) AS "oneToOne",
      (c.started_by = $1) AS "startedByMe",
      c.created_at AS "createdAt",
      c.ended_at AS "endedAt",
      p.joined_at AS "joinedAt",
      p.left_at AS "leftAt",
      d.declined_at AS "declinedAt"
    FROM calls c
    LEFT JOIN call_participants p
      ON p.call_id = c.id AND p.user_id = $1
    LEFT JOIN call_declines d
      ON d.call_id = c.id AND d.user_id = $1
    WHERE c.started_by = $1
       OR c.callee_id = $1
       OR p.user_id IS NOT NULL
       OR d.user_id IS NOT NULL
    ORDER BY c.created_at DESC, c.id DESC`,
    [userId],
  );

  return {
    calls: result.rows.map(row => ({
      id: row.id,
      circleId: row.circleId,
      mode: row.mode,
      status: row.status,
      oneToOne: row.oneToOne,
      startedByMe: row.startedByMe,
      createdAt: row.createdAt.toISOString(),
      endedAt: row.endedAt ? row.endedAt.toISOString() : null,
      joinedAt: row.joinedAt ? row.joinedAt.toISOString() : null,
      leftAt: row.leftAt ? row.leftAt.toISOString() : null,
      declinedAt: row.declinedAt ? row.declinedAt.toISOString() : null,
    })),
  };
}
