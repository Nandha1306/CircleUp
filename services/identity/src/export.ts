import type { Pool } from 'pg';
import { IdentityError } from './registration/errors.js';

/** The member's own account record as exported. */
export interface ExportedProfile {
  id: string;
  email: string;
  displayName: string;
  dateOfBirth: string;
  region: string;
  consentVersion: string;
  createdAt: string;
  teacher: boolean;
}

/** One login session belonging to the member, without its session id or credentials. */
export interface ExportedSession {
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
}

/** One parent-child link involving the member, without the other person's email or id. */
export interface ExportedParentLink {
  role: 'teen' | 'parent';
  status: string;
  createdAt: string;
  endedAt: string | null;
}

/** Everything Identity stores about one signed-in member for download. */
export interface IdentityExport {
  profile: ExportedProfile;
  sessions: ExportedSession[];
  parentLinks: ExportedParentLink[];
  /** When the "you are now 18" notice was created, or null if there was none. */
  adultNoticeAt: string | null;
}

/** Read one member's own profile, session history, answered parent links and turning-18 notice time. */
export async function memberExport(db: Pool, userId: string): Promise<IdentityExport> {
  const accountResult = await db.query<{
    id: string;
    email: string;
    displayName: string;
    dateOfBirth: string;
    region: string;
    consentVersion: string;
    createdAt: Date;
    teacher: boolean;
  }>(
    // Cast date_of_birth to text so pg never shifts a calendar date through a JS timezone.
    `SELECT
      a.id,
      a.email,
      a.display_name AS "displayName",
      a.date_of_birth::text AS "dateOfBirth",
      a.region,
      a.consent_version AS "consentVersion",
      a.created_at AS "createdAt",
      EXISTS (SELECT 1 FROM identity.teachers t WHERE t.account_id = a.id) AS teacher
    FROM identity.accounts a
    WHERE a.id = $1`,
    [userId],
  );

  const account = accountResult.rows[0];

  if (!account) {
    throw new IdentityError(401, 'INVALID_SESSION', 'Account is unavailable');
  }

  const sessionsResult = await db.query<{
    createdAt: Date;
    expiresAt: Date;
    revokedAt: Date | null;
  }>(
    `SELECT
      created_at AS "createdAt",
      expires_at AS "expiresAt",
      revoked_at AS "revokedAt"
    FROM identity.sessions
    WHERE account_id = $1
    ORDER BY created_at DESC`,
    [userId],
  );

  // Unanswered links received by email have guardian_id IS NULL, so matching guardian_id leaves them out.
  const linksResult = await db.query<{
    role: 'teen' | 'parent';
    status: string;
    createdAt: Date;
    endedAt: Date | null;
  }>(
    `SELECT
      CASE WHEN child_id = $1 THEN 'teen' ELSE 'parent' END AS role,
      status,
      created_at AS "createdAt",
      ended_at AS "endedAt"
    FROM identity.guardian_links
    WHERE child_id = $1 OR guardian_id = $1
    ORDER BY created_at DESC, id DESC`,
    [userId],
  );

  // Without an event id, the member was already 18 at the first deployment and got no notice.
  const adultNoticeResult = await db.query<{ recordedAt: Date }>(
    `SELECT recorded_at AS "recordedAt"
     FROM identity.adult_notices
     WHERE account_id = $1 AND event_id IS NOT NULL`,
    [userId],
  );

  return {
    profile: {
      id: account.id,
      email: account.email,
      displayName: account.displayName,
      dateOfBirth: account.dateOfBirth,
      region: account.region,
      consentVersion: account.consentVersion,
      createdAt: account.createdAt.toISOString(),
      teacher: account.teacher,
    },
    sessions: sessionsResult.rows.map(row => ({
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    })),
    parentLinks: linksResult.rows.map(row => ({
      role: row.role,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      endedAt: row.endedAt ? row.endedAt.toISOString() : null,
    })),
    adultNoticeAt: adultNoticeResult.rows[0]?.recordedAt.toISOString() ?? null,
  };
}
