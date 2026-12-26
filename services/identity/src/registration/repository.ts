// PostgreSQL adapter: SQL, record mapping and transaction lifecycle only; no OTP or age decisions.
import type { Pool, PoolClient } from 'pg';
import { SessionQueries } from '../sessions/repository.js';
import type { RefreshRecord, SessionRecord } from '../sessions/types.js';
import type { OtpChallenge } from '../otp-rules.js';
import { resolvePolicy } from '../policies.js';
import type {
  AccountIdentity,
  RegistrationPolicy,
  RegistrationProfile,
  RegistrationRepository,
  RegistrationTransaction,
} from './types.js';

/** A stored sign-in code as the database returns it. */
interface ChallengeRow {
  id: string;
  digest: Buffer;
  expires_at: Date;
  resend_at: Date;
  failed_attempts: number;
  consumed: boolean;
}

/** Registration queries on one locked connection. */
class PostgresRegistrationTransaction implements RegistrationTransaction {
  /** Keep every statement on the connection already locked by the repository. */
  constructor(private readonly client: PoolClient) {}

  /** Save the initial login on this registration connection, before account/OTP commit. */
  async createSession(session: SessionRecord, refresh: RefreshRecord): Promise<void> {
    await new SessionQueries(this.client).createSession(session, refresh);
  }

  /** Read the parent rule's facts on this connection, where the new account is already visible. */
  lockGuardianFacts(accountId: string, now?: Date) {
    return new SessionQueries(this.client).lockGuardianFacts(accountId, now);
  }

  /** Map SQL timestamp/column names to the shared OTP record; do not evaluate the code here. */
  async findChallenge(email: string): Promise<OtpChallenge | undefined> {
    const row = (
      await this.client.query<ChallengeRow>(
        'SELECT * FROM identity.email_challenges WHERE email=$1',
        [email],
      )
    ).rows[0];

    if (!row) return undefined;

    return {
      id: row.id,
      digest: row.digest,
      expiresAt: row.expires_at.getTime(),
      resendAt: row.resend_at.getTime(),
      failedAttempts: row.failed_attempts,
      consumed: row.consumed,
    };
  }

  /** Insert or replace the prepared challenge, including its reset attempts and consumed flag. */
  async saveChallenge(email: string, challenge: OtpChallenge): Promise<void> {
    await this.client.query(
      `INSERT INTO identity.email_challenges(email,id,digest,expires_at,resend_at,failed_attempts,consumed)
      VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(email) DO UPDATE SET id=EXCLUDED.id,
      digest=EXCLUDED.digest,expires_at=EXCLUDED.expires_at,resend_at=EXCLUDED.resend_at,
      failed_attempts=EXCLUDED.failed_attempts,consumed=EXCLUDED.consumed`,
      [
        email,
        challenge.id,
        challenge.digest,
        new Date(challenge.expiresAt),
        new Date(challenge.resendAt),
        challenge.failedAttempts,
        challenge.consumed,
      ],
    );
  }

  /** Persist the count decided by shared rules while this email remains transaction-locked. */
  async saveAttempts(email: string, attempts: number): Promise<void> {
    await this.client.query(
      'UPDATE identity.email_challenges SET failed_attempts=$2 WHERE email=$1',
      [email, attempts],
    );
  }

  /** Mark success only after account validation and session-boundary checks have succeeded. */
  async consumeChallenge(email: string): Promise<void> {
    await this.client.query('UPDATE identity.email_challenges SET consumed=true WHERE email=$1', [
      email,
    ]);
  }

  /** Fetch only account identity here; DOB stays in its private table. */
  async findAccount(email: string): Promise<AccountIdentity | undefined> {
    return (
      await this.client.query<AccountIdentity>(
        'SELECT id,email FROM identity.accounts WHERE email=$1',
        [email],
      )
    ).rows[0];
  }

  /** Keep scoped policy resolution stable against edits until registration commits. */
  async readPolicy(region?: string): Promise<RegistrationPolicy> {
    await this.client.query(
      "SELECT pg_advisory_xact_lock_shared(hashtextextended('identity:policies',0))",
    );

    return resolvePolicy(this.client, region);
  }

  /** Save a validated account/profile using parameters rather than interpolating user input into SQL. */
  async insertAccount(
    account: AccountIdentity,
    profile: RegistrationProfile,
    now: Date,
    policyVersion: number,
  ): Promise<void> {
    await this.client.query(
      `INSERT INTO identity.accounts(id,email,email_verified_at,display_name,date_of_birth,
      region,consent_version,registration_policy_version) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        account.id,
        account.email,
        now,
        profile.displayName.trim(),
        profile.dateOfBirth,
        profile.region,
        profile.consentVersion,
        policyVersion,
      ],
    );
  }
}

/** Registration storage in PostgreSQL. */
export class PostgresRegistrationRepository implements RegistrationRepository {
  /** Reuse the service's dedicated pool; the owner still closes it at shutdown. */
  constructor(private readonly pool: Pool) {}

  /** Confirm required tables and the global policy exist before reporting readiness. */
  async ready(): Promise<void> {
    await this.pool.query('SELECT email FROM identity.email_challenges LIMIT 0');
    await this.pool.query('SELECT id FROM identity.accounts LIMIT 0');

    if (
      (await this.pool.query("SELECT version FROM identity.policies WHERE scope_type='global'"))
        .rowCount !== 1
    ) {
      throw new Error('Identity registration policy missing');
    }
  }

  /** Serialize one email across replicas; commit callback results, roll back exceptions and always release. */
  async transaction<T>(
    email: string,
    work: (transaction: RegistrationTransaction) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');

      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `identity:email:${email}`,
      ]);

      const result = await work(new PostgresRegistrationTransaction(client));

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
