import { checkRegistrationAge } from './registration-age-policy.js';
import { ADULT_AGE } from './guardians/rules.js';
import type { Pool } from 'pg';
import type { MemberProfile, ProfileRepository } from './profile.js';

// Never select DOB or consent metadata into a public profile response.
const publicColumns = `id, email, display_name AS "displayName", region, true AS "dateOfBirthLocked",
  EXISTS (SELECT 1 FROM identity.teachers t WHERE t.account_id = accounts.id) AS teacher`;

/** Read the account fields another service may check: public display names and teacher status. */
export class PostgresDisplayNames {
  constructor(private readonly pool: Pool) {}

  /** Return the id and display name of each known account; unknown ids are left out. */
  async displayNames(accountIds: string[]): Promise<{ id: string; displayName: string }[]> {
    const result = await this.pool.query<{ id: string; displayName: string }>(
      'SELECT id, display_name AS "displayName" FROM identity.accounts WHERE id = ANY($1::uuid[])',
      [accountIds],
    );

    return result.rows;
  }

  /** Return only the ID of an active account that owns this invitation address. */
  async findAccountByEmail(email: string): Promise<string | undefined> {
    const result = await this.pool.query<{ id: string }>(
      `SELECT a.id FROM identity.accounts a
       WHERE lower(a.email)=lower($1) AND NOT a.suspended
         AND NOT EXISTS (SELECT 1 FROM identity.account_deletions d
           WHERE d.account_id=a.id AND d.status='ERASING')
       LIMIT 1`,
      [email],
    );

    return result.rows[0]?.id;
  }

  /** Report whether this account is currently marked as a teacher. */
  async isTeacher(accountId: string): Promise<boolean> {
    const result = await this.pool.query<{ teacher: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM identity.teachers WHERE account_id = $1) AS teacher',
      [accountId],
    );

    return result.rows[0]?.teacher === true;
  }

  /** Report whether this account may still act, is an adult today, and is a teacher. */
  async accountStatus(
    accountId: string,
  ): Promise<{ active: boolean; adult: boolean; teacher: boolean }> {
    const result = await this.pool.query<{ active: boolean; dateOfBirth: string; teacher: boolean }>(
      `SELECT NOT a.suspended AND NOT EXISTS (
                SELECT 1 FROM identity.account_deletions d
                WHERE d.account_id = a.id AND d.status = 'ERASING'
              ) AS active,
              a.date_of_birth::text AS "dateOfBirth",
              EXISTS (SELECT 1 FROM identity.teachers t WHERE t.account_id = a.id) AS teacher
       FROM identity.accounts a WHERE a.id = $1`,
      [accountId],
    );
    const row = result.rows[0];
    if (!row) return { active: false, adult: false, teacher: false };

    const today = new Date().toISOString().slice(0, 10);
    const adult = checkRegistrationAge(row.dateOfBirth, today, {
      registrationAgeMin: ADULT_AGE,
      registrationAgeMax: Number.MAX_SAFE_INTEGER,
    }).eligible;

    return { active: row.active, adult, teacher: row.teacher };
  }
}

/** Profile storage in PostgreSQL. */
export class PostgresProfileRepository implements ProfileRepository {
  constructor(private readonly pool: Pool) {}

  /** Read one profile. */
  async find(accountId: string): Promise<MemberProfile | undefined> {
    const result = await this.pool.query<MemberProfile>(
      `SELECT ${publicColumns} FROM identity.accounts WHERE id=$1`,
      [accountId],
    );

    return result.rows[0];
  }

  /** Update only the display name. */
  async rename(accountId: string, displayName: string): Promise<MemberProfile | undefined> {
    // A fixed column assignment prevents profile requests from changing DOB or account authority.
    const result = await this.pool.query<MemberProfile>(
      `UPDATE identity.accounts SET display_name=$2 WHERE id=$1 RETURNING ${publicColumns}`,
      [accountId, displayName],
    );

    return result.rows[0];
  }
}
