import type { Pool } from 'pg';
import type { MemberProfile, ProfileRepository } from './profile.js';

// Never select DOB or consent metadata into a public profile response.
const publicColumns = `id, email, display_name AS "displayName", region, true AS "dateOfBirthLocked"`;

export class PostgresProfileRepository implements ProfileRepository {
  constructor(private readonly pool: Pool) {}

  async find(accountId: string): Promise<MemberProfile | undefined> {
    const result = await this.pool.query<MemberProfile>(
      `SELECT ${publicColumns} FROM identity.accounts WHERE id=$1`,
      [accountId],
    );
    return result.rows[0];
  }

  async rename(accountId: string, displayName: string): Promise<MemberProfile | undefined> {
    // A fixed column assignment prevents profile requests from changing DOB or account authority.
    const result = await this.pool.query<MemberProfile>(
      `UPDATE identity.accounts SET display_name=$2 WHERE id=$1 RETURNING ${publicColumns}`,
      [accountId, displayName],
    );
    return result.rows[0];
  }
}
