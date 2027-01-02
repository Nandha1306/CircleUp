// Pool shares connections; PoolClient is one reserved connection used for a transaction.
import type { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { enqueueRevocation } from '../events/repository.js';
import { IdentityError } from '../registration/errors.js';
import type { GuardianFacts } from '../guardians/rules.js';
import type { RefreshRecord, SessionRecord, SessionWriter } from './types.js';

/** A refresh credential with its login, both read under lock. */
interface LockedRefresh {
  session: SessionRecord;
  refresh: RefreshRecord;
}

/** SQL operations on the connection owned by the surrounding transaction. */
export class SessionQueries implements SessionWriter {
  /** Reuse a reserved connection so registration and session writes commit together. */
  constructor(private readonly client: PoolClient) {}

  /** Insert one login family and its initial protected refresh generation. */
  async createSession(session: SessionRecord, refresh: RefreshRecord): Promise<void> {
    // $1/$2/$3 receive values from the separate array, keeping values out of SQL text.
    await this.client.query(
      'INSERT INTO identity.sessions(id,account_id,expires_at) VALUES($1,$2,$3)',
      [session.id, session.accountId, session.expiresAt],
    );

    // Await the second insert: a failure must propagate to the surrounding rollback.
    await this.addRefresh(refresh);
  }

  /** Reject session creation or refresh once account erasure has started or is past due. */
  async assertNotErasing(accountId: string, now: Date = new Date()): Promise<void> {
    const erasing = await this.client.query(
      `SELECT 1
       FROM identity.account_deletions
       WHERE account_id = $1
         AND (status = 'ERASING' OR (status = 'SCHEDULED' AND erase_at <= $2))
       LIMIT 1`,
      [accountId, now],
    );

    if (erasing.rowCount) {
      throw new IdentityError(
        409,
        'ACCOUNT_BEING_ERASED',
        'This account is being deleted. You can register again when it is finished.',
      );
    }
  }

  /** Hold the account so a parent cannot withdraw between this read and the new login's commit. */
  async lockGuardianFacts(accountId: string, now: Date = new Date()): Promise<GuardianFacts> {
    // Suspension locks the same row before revoking every session. A login
    // must either commit before that sweep or see the suspended account.
    const active = await this.client.query(
      'SELECT id FROM identity.accounts WHERE id=$1 AND NOT suspended FOR SHARE', [accountId],
    );
    if (!active.rowCount) throw new IdentityError(403, 'ACCESS_DENIED', 'Sign-in unavailable');
    // A separate statement sees changes committed while the lock was waiting.
    return this.guardianFacts(accountId, now);
  }

  /** Read the birth date and whether any parent link is approved right now. */
  async guardianFacts(accountId: string, now: Date = new Date()): Promise<GuardianFacts> {
    await this.assertNotErasing(accountId, now);

    const facts = (
      await this.client.query<GuardianFacts>(
        `SELECT a.date_of_birth::text AS "dateOfBirth",EXISTS(
         SELECT 1 FROM identity.guardian_links l WHERE l.child_id=a.id AND l.status='ACTIVE'
       ) AS "hasGuardian" FROM identity.accounts a WHERE a.id=$1`,
        [accountId],
      )
    ).rows[0];

    if (!facts) throw new Error('Session account is missing');

    return facts;
  }

  /** Store only the digest, retaining used generations until their family expires. */
  async addRefresh(refresh: RefreshRecord): Promise<void> {
    await this.client.query(
      `INSERT INTO identity.refresh_credentials(digest,session_id,expires_at)
       VALUES($1,$2,$3)`,
      [refresh.digest, refresh.sessionId, refresh.expiresAt],
    );
  }

  /** Lock the family first, then reread generation state after any competing refresh commits. */
  async lockRefresh(digest: string): Promise<LockedRefresh | undefined> {
    // Lock account before session so refresh shares the same lock order as deletion.
    const owner = (
      await this.client.query<{ accountId: string }>(
        `SELECT s.account_id AS "accountId"
         FROM identity.sessions s
         JOIN identity.refresh_credentials r ON r.session_id=s.id
         WHERE r.digest=$1`,
        [digest],
      )
    ).rows[0];

    if (!owner) return undefined;

    await this.client.query('SELECT id FROM identity.accounts WHERE id=$1 FOR SHARE', [
      owner.accountId,
    ]);

    // JOIN finds the owning account/family. AS maps SQL names to TypeScript field names.
    // FOR UPDATE OF s serializes every refresh generation belonging to this family.
    const session = (
      await this.client.query<SessionRecord>(
        `SELECT s.id,s.account_id AS "accountId",a.email,
              s.expires_at AS "expiresAt",s.revoked_at AS "revokedAt"
       FROM identity.sessions s
       JOIN identity.refresh_credentials r ON r.session_id=s.id
       JOIN identity.accounts a ON a.id=s.account_id
       WHERE r.digest=$1 AND NOT a.suspended FOR UPDATE OF s`,
        [digest],
      )
    ).rows[0];

    // rows[0] is absent for an unknown digest; do not create a session for it.
    if (!session) return undefined;

    // A separate statement sees the winning request's used_at under READ COMMITTED.
    const refresh = (
      await this.client.query<RefreshRecord>(
        `SELECT digest,session_id AS "sessionId",expires_at AS "expiresAt",used_at AS "usedAt"
       FROM identity.refresh_credentials WHERE digest=$1`,
        [digest],
      )
    ).rows[0];

    return refresh ? { session, refresh } : undefined;
  }

  /** Mark a generation used while the family lock prevents concurrent rotation. */
  async useRefresh(digest: string, now: Date): Promise<void> {
    await this.client.query('UPDATE identity.refresh_credentials SET used_at=$2 WHERE digest=$1', [
      digest,
      now,
    ]);
  }

  /** Whether any other token of this login was used at or after the given time. */
  async rotatedSince(sessionId: string, since: Date, except: string): Promise<boolean> {
    const found = await this.client.query(
      `SELECT 1 FROM identity.refresh_credentials
       WHERE session_id=$1 AND used_at>=$2 AND digest<>$3 LIMIT 1`,
      [sessionId, since, except],
    );

    return found.rows.length > 0;
  }

  /** Mark every unused token of this login as long used, so presenting one is treated as reuse. */
  async voidUnused(sessionId: string, usedAt: Date): Promise<void> {
    await this.client.query(
      'UPDATE identity.refresh_credentials SET used_at=$2 WHERE session_id=$1 AND used_at IS NULL',
      [sessionId, usedAt],
    );
  }

  /** Persist revocation for this login only; unrelated device sessions remain active. */
  async revoke(sessionId: string, now: Date, requestId: string = randomUUID()): Promise<void> {
    // Only the first transition queues an event, including when revocations race.
    const changed = await this.client.query<{ accountId: string }>(
      `UPDATE identity.sessions SET revoked_at=$2 WHERE id=$1 AND revoked_at IS NULL
       RETURNING account_id AS "accountId"`,
      [sessionId, now],
    );

    const account = changed.rows[0];
    if (!account) return;

    await enqueueRevocation(this.client, {
      id: randomUUID(),
      type: 'account.revoked',
      version: 1,
      source: 'identity',
      occurredAt: now.toISOString(),
      subject: account.accountId,
      requestId,
      data: { userId: account.accountId, sessionId },
    });
  }
}

/** Own connection acquisition and transaction lifecycle; session decisions live in SessionService. */
export class SessionRepository {
  /** Reuse Identity's pool rather than creating another database owner. */
  constructor(private readonly pool: Pool) {}

  /** Fail readiness if the session migration has not been applied. */
  async ready(): Promise<void> {
    // LIMIT 0 checks that tables/columns are accessible without fetching credential rows.
    await this.pool.query('SELECT id FROM identity.sessions LIMIT 0');
    await this.pool.query('SELECT digest FROM identity.refresh_credentials LIMIT 0');
    await this.pool.query('SELECT id FROM identity.event_outbox LIMIT 0');
    await this.pool.query('SELECT replaces_id FROM identity.guardian_links LIMIT 0');
    await this.pool.query('SELECT suspended FROM identity.accounts LIMIT 0');
  }

  /** Read current family state so a valid JWT signature cannot bypass logout/replay revocation. */
  async find(sessionId: string): Promise<SessionRecord | undefined> {
    return (
      await this.pool.query<SessionRecord>(
        `SELECT s.id,s.account_id AS "accountId",a.email,
              s.expires_at AS "expiresAt",s.revoked_at AS "revokedAt"
       FROM identity.sessions s JOIN identity.accounts a ON a.id=s.account_id
       WHERE s.id=$1 AND NOT a.suspended`,
        [sessionId],
      )
    ).rows[0];
  }

  /** Commit callback outcomes, roll back thrown failures and always release the connection. */
  async transaction<T>(work: (queries: SessionQueries) => Promise<T>): Promise<T> {
    // T is the callback's result type. Every query below uses this same reserved connection.
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      // work is supplied by the service; returning from it commits, throwing rolls back.
      const result = await work(new SessionQueries(client));

      await client.query('COMMIT');

      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      // Release on success and failure so the pool does not run out of connections.
      client.release();
    }
  }
}
