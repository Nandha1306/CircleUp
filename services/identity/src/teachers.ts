import type { Pool } from 'pg';
import { isAdult } from './guardians/rules.js';
import { emailKey } from './registration/email.js';
import { IdentityError } from './registration/errors.js';

/** A teacher entry shown to global Identity admins. */
export interface Teacher {
  id: string;
  email: string;
  displayName: string;
}

/** The result returned after granting or removing teacher status. */
export interface TeacherStatus extends Teacher {
  teacher: boolean;
}

/** Account row locked while changing teacher status; birth date never leaves this module. */
interface LockedAccount extends Teacher {
  dateOfBirth: string;
}

/** Manages adult teacher markers and their audit history in PostgreSQL. */
export class TeacherService {
  /** Use Identity's shared pool and clock. */
  constructor(
    private readonly pool: Pool,
    private readonly now: () => number = Date.now,
  ) {}

  /** List up to 200 current teachers ordered by display name, then id. */
  async list(): Promise<Teacher[]> {
    const result = await this.pool.query<Teacher>(
      `SELECT a.id, a.email, a.display_name AS "displayName"
       FROM identity.teachers t
       JOIN identity.accounts a ON a.id = t.account_id
       ORDER BY a.display_name, a.id
       LIMIT 200`,
    );

    return result.rows;
  }

  /** Grant or remove teacher status for one account inside a single transaction. */
  async set(
    adminId: string,
    email: string,
    teacher: boolean,
    requestId: string,
  ): Promise<TeacherStatus> {
    const normalizedEmail = emailKey(email);
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');

      // Lock the account row so concurrent changes serialize and audit once per real transition.
      const account = (
        await client.query<LockedAccount>(
          `SELECT id, email, display_name AS "displayName", date_of_birth::text AS "dateOfBirth"
           FROM identity.accounts
           WHERE email = $1
           FOR UPDATE`,
          [normalizedEmail],
        )
      ).rows[0];

      if (!account) {
        throw new IdentityError(404, 'ACCOUNT_NOT_FOUND', 'Account not found');
      }

      if (teacher && !isAdult(account.dateOfBirth, this.now())) {
        throw new IdentityError(409, 'ADULT_REQUIRED', 'A teacher must be 18 or older');
      }

      if (teacher) {
        const inserted = await client.query(
          `INSERT INTO identity.teachers (account_id, granted_by)
           VALUES ($1, $2)
           ON CONFLICT (account_id) DO NOTHING`,
          [account.id, adminId],
        );

        if (inserted.rowCount) {
          await client.query(
            `INSERT INTO identity.teacher_changes (account_id, admin_id, action, request_id)
             VALUES ($1, $2, 'GRANTED', $3)`,
            [account.id, adminId, requestId],
          );
        }
      } else {
        const deleted = await client.query(
          'DELETE FROM identity.teachers WHERE account_id = $1',
          [account.id],
        );

        if (deleted.rowCount) {
          await client.query(
            `INSERT INTO identity.teacher_changes (account_id, admin_id, action, request_id)
             VALUES ($1, $2, 'REMOVED', $3)`,
            [account.id, adminId, requestId],
          );
        }
      }

      await client.query('COMMIT');

      return {
        id: account.id,
        email: account.email,
        displayName: account.displayName,
        teacher,
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
