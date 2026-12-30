import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { SessionQueries } from '../sessions/repository.js';

/** Life cycle of a parent link. */
export type LinkStatus = 'PENDING' | 'ACTIVE' | 'DECLINED' | 'CANCELLED' | 'WITHDRAWN' | 'EXPIRED';

/** A teen's request to a parent, and its outcome. */
export interface GuardianLink {
  id: string;
  childId: string;
  guardianEmail: string;
  guardianId: string | null;
  status: LinkStatus;
  createdAt: Date;
  expiresAt: Date;
  /** Set when a current parent asked another adult to take over that link. */
  replacesId?: string | null;
}

/** A link with the names each side needs, plus private birth dates for the age rule. */
export interface NamedLink extends GuardianLink {
  childName: string;
  childEmail: string;
  childBirthDate: string;
  guardianName: string | null;
}

/** The account facts needed to apply parent rules. */
export interface GuardianAccount {
  id: string;
  email: string;
  dateOfBirth: string;
}

/** Permanent record of a parent's yes, no or withdrawal. */
export interface ConsentRecord {
  linkId: string;
  guardianId: string;
  action: 'GRANTED' | 'DECLINED' | 'WITHDRAWN';
  consentVersion?: string;
  requestId: string;
  at: Date;
}

// Columns selected for a link, renamed to camelCase.
const linkColumns = `l.id,l.child_id AS "childId",l.guardian_email AS "guardianEmail",
  l.guardian_id AS "guardianId",l.status,l.created_at AS "createdAt",l.expires_at AS "expiresAt",
  l.replaces_id AS "replacesId"`;

/** SQL that runs on one reserved connection inside the caller's transaction. */
export class GuardianQueries {
  /** Use the transaction's connection. */
  constructor(private readonly client: PoolClient) {}

  /** Lock the teen first in every change, so decisions and new logins happen one at a time. */
  async lockChild(childId: string): Promise<GuardianAccount | undefined> {
    return (
      await this.client.query<GuardianAccount>(
        `SELECT id,email,date_of_birth::text AS "dateOfBirth"
       FROM identity.accounts WHERE id=$1 FOR UPDATE`,
        [childId],
      )
    ).rows[0];
  }

  /** Read one account. */
  async account(id: string): Promise<GuardianAccount | undefined> {
    return (
      await this.client.query<GuardianAccount>(
        'SELECT id,email,date_of_birth::text AS "dateOfBirth" FROM identity.accounts WHERE id=$1',
        [id],
      )
    ).rows[0];
  }

  /** Read one parent link. */
  async link(id: string): Promise<GuardianLink | undefined> {
    return (
      await this.client.query<GuardianLink>(
        `SELECT ${linkColumns} FROM identity.guardian_links l WHERE l.id=$1`,
        [id],
      )
    ).rows[0];
  }

  /** Close unanswered requests whose time is over, so the teen can ask again. */
  async expire(childId: string, now: Date): Promise<void> {
    await this.client.query(
      `UPDATE identity.guardian_links SET status='EXPIRED',ended_at=$2
       WHERE child_id=$1 AND status='PENDING' AND expires_at<=$2`,
      [childId, now],
    );
  }

  /** The teen's pending and approved links. */
  async openLinks(childId: string): Promise<GuardianLink[]> {
    return (
      await this.client.query<GuardianLink>(
        `SELECT ${linkColumns} FROM identity.guardian_links l
       WHERE l.child_id=$1 AND l.status IN ('PENDING','ACTIVE')`,
        [childId],
      )
    ).rows;
  }

  /** How many requests the teen sent since a time, for the daily limit. */
  async requestsSince(childId: string, since: Date): Promise<number> {
    return (
      await this.client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM identity.guardian_links WHERE child_id=$1 AND created_at>$2',
        [childId, since],
      )
    ).rows[0].count;
  }

  /** Save a new request. */
  async insert(link: GuardianLink): Promise<void> {
    await this.client.query(
      `INSERT INTO identity.guardian_links(
         id,child_id,guardian_email,status,created_at,expires_at,replaces_id)
       VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [
        link.id,
        link.childId,
        link.guardianEmail,
        link.status,
        link.createdAt,
        link.expiresAt,
        link.replacesId ?? null,
      ],
    );
  }

  /** Record a new status. A null guardianId keeps the value already stored. */
  async setStatus(
    id: string,
    status: LinkStatus,
    guardianId: string | null,
    now: Date,
  ): Promise<void> {
    await this.client.query(
      `UPDATE identity.guardian_links SET status=$2,guardian_id=COALESCE($3,guardian_id),
         ended_at=CASE WHEN $2='ACTIVE' THEN NULL ELSE $4::timestamptz END
       WHERE id=$1`,
      [id, status, guardianId, now],
    );
  }

  /** Append to the consent history. */
  async addConsent(record: ConsentRecord): Promise<void> {
    await this.client.query(
      `INSERT INTO identity.guardian_consents(id,link_id,guardian_id,action,consent_version,request_id,created_at)
       VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [
        randomUUID(),
        record.linkId,
        record.guardianId,
        record.action,
        record.consentVersion ?? null,
        record.requestId,
        record.at,
      ],
    );
  }

  /** Sign the account out everywhere; each revoked login also queues its account.revoked event. */
  async revokeSessions(accountId: string, now: Date, requestId: string): Promise<void> {
    const sessions = (
      await this.client.query<{ id: string }>(
        'SELECT id FROM identity.sessions WHERE account_id=$1 AND revoked_at IS NULL ORDER BY id',
        [accountId],
      )
    ).rows;

    const queries = new SessionQueries(this.client);

    for (const session of sessions) await queries.revoke(session.id, now, requestId);
  }
}

/** Database access for parent links. */
export class GuardianRepository {
  /** Use Identity's shared pool. */
  constructor(private readonly pool: Pool) {}

  /**
   * Read every open link in which this account is the teen, the invited email or the parent,
   * plus a waiting handover of a link this account holds as the parent.
   */
  async openLinksFor(
    accountId: string,
  ): Promise<{ account?: GuardianAccount; links: NamedLink[] }> {
    const account = (
      await this.pool.query<GuardianAccount>(
        'SELECT id,email,date_of_birth::text AS "dateOfBirth" FROM identity.accounts WHERE id=$1',
        [accountId],
      )
    ).rows[0];

    if (!account) return { links: [] };

    const links = (
      await this.pool.query<NamedLink>(
        `SELECT ${linkColumns},c.display_name AS "childName",c.email AS "childEmail",
              c.date_of_birth::text AS "childBirthDate",g.display_name AS "guardianName"
       FROM identity.guardian_links l
       JOIN identity.accounts c ON c.id=l.child_id
       LEFT JOIN identity.accounts g ON g.id=l.guardian_id
       WHERE (l.status IN ('PENDING','ACTIVE') AND l.child_id=$1)
          OR (l.status='PENDING' AND l.guardian_email=$2)
          OR (l.status='ACTIVE' AND l.guardian_id=$1)
          OR (l.status='PENDING' AND l.replaces_id IN (
               SELECT id FROM identity.guardian_links WHERE guardian_id=$1 AND status='ACTIVE'))
       ORDER BY l.created_at DESC,l.id LIMIT 100`,
        [accountId, account.email],
      )
    ).rows;

    return { account, links };
  }

  /** Return the teen's birth date only when an approved link joins these two accounts. */
  async linkedChildBirthDate(guardianId: string, childId: string): Promise<string | undefined> {
    return (
      await this.pool.query<{ dateOfBirth: string }>(
        `SELECT c.date_of_birth::text AS "dateOfBirth"
       FROM identity.guardian_links l JOIN identity.accounts c ON c.id=l.child_id
       WHERE l.guardian_id=$1 AND l.child_id=$2 AND l.status='ACTIVE' LIMIT 1`,
        [guardianId, childId],
      )
    ).rows[0]?.dateOfBirth;
  }

  /** Commit the callback's result, or undo every change when it throws. */
  async transaction<T>(work: (queries: GuardianQueries) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      const result = await work(new GuardianQueries(client));

      await client.query('COMMIT');

      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
