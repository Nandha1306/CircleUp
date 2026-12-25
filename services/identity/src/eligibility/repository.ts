import type { Pool } from 'pg';

/** The one lookup the age check needs. */
export interface EligibilityAccounts {
  findBirthDate(accountId: string): Promise<string | undefined>;
}

/** Read private account data with a database-side limit shorter than the Groups RPC deadline. */
export class PostgresEligibilityAccounts implements EligibilityAccounts {
  /** Share Identity's pool; a lookup reserves and releases its own connection. */
  constructor(private readonly pool: Pool) {}

  /** Read DATE as text so a machine timezone cannot shift the birthday. */
  async findBirthDate(accountId: string): Promise<string | undefined> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      // SET LOCAL lasts for this transaction only; pooled connections keep their normal defaults.
      await client.query('SET LOCAL statement_timeout = 800');

      const account = (
        await client.query<{ dateOfBirth: string }>(
          'SELECT date_of_birth::text AS "dateOfBirth" FROM identity.accounts WHERE id=$1',
          [accountId],
        )
      ).rows[0];

      await client.query('COMMIT');

      return account?.dateOfBirth;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
