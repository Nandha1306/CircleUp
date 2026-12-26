import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { GuardianQueries } from './guardians/repository.js';
import { IdentityError } from './registration/errors.js';

/** Exact seven member-data services that must confirm account erasure. */
export const ERASURE_SERVICES = [
  'groups',
  'location',
  'media',
  'notifications',
  'expenses',
  'calls',
  'events',
] as const;

/** One owning service name allowed in erasure calls. */
export type ErasureService = (typeof ERASURE_SERVICES)[number];

/** Current deletion schedule shown to the signed-in member. */
export type DeletionStatus =
  | { scheduled: false }
  | { scheduled: true; eraseAt: string };

/** One account waiting for a service to erase its data. */
export interface DueErasure {
  userId: string;
  email: string;
}

const ERASURE_SERVICE_SET: ReadonlySet<string> = new Set(ERASURE_SERVICES);
const DELETION_WAIT_MS = 7 * 24 * 60 * 60_000;

/** Reject any service name outside the seven approved erasure services. */
export function isErasureService(service: string): service is ErasureService {
  return ERASURE_SERVICE_SET.has(service);
}

/** Reject unknown service names before touching the database. */
function requireService(service: string): ErasureService {
  if (!isErasureService(service)) {
    throw new IdentityError(400, 'INVALID_SERVICE', 'Unknown erasure service');
  }

  return service;
}

/** Coordinates the 7-day deletion wait, revocation and final Identity erasure. */
export class AccountDeletions {
  /** Reuse Identity's pool and allow tests to supply a deterministic clock. */
  constructor(
    private readonly pool: Pool,
    private readonly now: () => number = Date.now,
  ) {}

  /** Run work in one transaction, rolling back on any thrown error. */
  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      const result = await work(client);

      await client.query('COMMIT');

      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /** Return whether this account has an open deletion wait or erasure in progress. */
  async status(accountId: string): Promise<DeletionStatus> {
    const row = (
      await this.pool.query<{ eraseAt: Date }>(
        `SELECT erase_at AS "eraseAt"
         FROM identity.account_deletions
         WHERE account_id = $1 AND status IN ('SCHEDULED', 'ERASING')`,
        [accountId],
      )
    ).rows[0];

    return row ? { scheduled: true, eraseAt: row.eraseAt.toISOString() } : { scheduled: false };
  }

  /** Schedule deletion in 7 days (idempotent) and revoke every live session with outbox events. */
  async schedule(accountId: string, requestId: string = randomUUID()): Promise<DeletionStatus> {
    return this.transaction(async client => {
      // Lock order is always account row first, then deletion row.
      const account = await client.query(
        'SELECT id FROM identity.accounts WHERE id = $1 FOR UPDATE',
        [accountId],
      );

      if (!account.rowCount) {
        throw new IdentityError(404, 'ACCOUNT_NOT_FOUND', 'Account is unavailable');
      }

      const now = new Date(this.now());

      const existing = (
        await client.query<{ eraseAt: Date }>(
          `SELECT erase_at AS "eraseAt"
           FROM identity.account_deletions
           WHERE account_id = $1 AND status IN ('SCHEDULED', 'ERASING')
           FOR UPDATE`,
          [accountId],
        )
      ).rows[0];

      let eraseAt = existing?.eraseAt;

      if (!eraseAt) {
        eraseAt = new Date(now.getTime() + DELETION_WAIT_MS);

        await client.query(
          `INSERT INTO identity.account_deletions(id, account_id, status, requested_at, erase_at)
           VALUES ($1, $2, 'SCHEDULED', $3, $4)`,
          [randomUUID(), accountId, now, eraseAt],
        );
      }

      await new GuardianQueries(client).revokeSessions(accountId, now, requestId);

      return { scheduled: true, eraseAt: eraseAt.toISOString() };
    });
  }

  /** Cancel a scheduled deletion only while erase_at is still in the future. */
  async cancel(accountId: string): Promise<void> {
    await this.transaction(async client => {
      // Lock order is always account row first, then deletion row.
      await client.query('SELECT id FROM identity.accounts WHERE id = $1 FOR UPDATE', [accountId]);

      const row = (
        await client.query<{ id: string; status: string; eraseAt: Date }>(
          `SELECT id, status, erase_at AS "eraseAt"
           FROM identity.account_deletions
           WHERE account_id = $1 AND status IN ('SCHEDULED', 'ERASING')
           FOR UPDATE`,
          [accountId],
        )
      ).rows[0];

      if (!row) return;

      const now = new Date(this.now());

      if (row.status === 'ERASING' || row.eraseAt <= now) {
        throw new IdentityError(
          409,
          'DELETION_STARTED',
          'Deletion has already started and cannot be cancelled',
        );
      }

      await client.query(
        `UPDATE identity.account_deletions
         SET status = 'CANCELLED', finished_at = $2
         WHERE id = $1 AND status = 'SCHEDULED'`,
        [row.id, now],
      );
    });
  }

  /** Promote past-due waits to ERASING, then return up to 50 pending accounts for one service. */
  async due(service: string): Promise<DueErasure[]> {
    const validService = requireService(service);

    return this.transaction(async client => {
      const now = new Date(this.now());

      const candidates = (
        await client.query<{ accountId: string }>(
          `SELECT account_id AS "accountId"
           FROM identity.account_deletions
           WHERE status = 'SCHEDULED' AND erase_at <= $1
           ORDER BY account_id`,
          [now],
        )
      ).rows;

      const guardians = new GuardianQueries(client);

      for (const candidate of candidates) {
        // Lock the account row before the deletion row to match every other transaction.
        await client.query('SELECT id FROM identity.accounts WHERE id = $1 FOR UPDATE', [
          candidate.accountId,
        ]);

        const moved = await client.query(
          `UPDATE identity.account_deletions
           SET status = 'ERASING'
           WHERE account_id = $1 AND status = 'SCHEDULED' AND erase_at <= $2
           RETURNING id`,
          [candidate.accountId, now],
        );

        if (moved.rowCount) {
          await guardians.revokeSessions(candidate.accountId, now, randomUUID());
        }
      }

      const rows = (
        await client.query<DueErasure>(
          `SELECT d.account_id AS "userId",
                  CASE WHEN $1 = 'groups' THEN COALESCE(a.email, '') ELSE '' END AS email
           FROM identity.account_deletions d
           LEFT JOIN identity.accounts a ON a.id = d.account_id
           WHERE d.status = 'ERASING'
             AND NOT EXISTS (
               SELECT 1 FROM identity.account_erasure_receipts r
               WHERE r.deletion_id = d.id AND r.service = $1
             )
             -- Groups goes first, so no service can store something new about a current member.
             AND ($1 = 'groups' OR EXISTS (
               SELECT 1 FROM identity.account_erasure_receipts g
               WHERE g.deletion_id = d.id AND g.service = 'groups'
             ))
           ORDER BY d.erase_at ASC, d.requested_at ASC, d.id ASC
           LIMIT 50`,
          [validService],
        )
      ).rows;

      return rows;
    });
  }

  /** Record one service receipt and delete the Identity account once all seven confirm. */
  async confirm(service: string, accountId: string): Promise<void> {
    const validService = requireService(service);

    await this.transaction(async client => {
      // Lock order is always account row first, then deletion row.
      const account = (
        await client.query<{ email: string }>(
          'SELECT email FROM identity.accounts WHERE id = $1 FOR UPDATE',
          [accountId],
        )
      ).rows[0];

      const deletion = (
        await client.query<{ id: string }>(
          `SELECT id
           FROM identity.account_deletions
           WHERE account_id = $1 AND status = 'ERASING'
           FOR UPDATE`,
          [accountId],
        )
      ).rows[0];

      if (!deletion) return;

      const now = new Date(this.now());

      await client.query(
        `INSERT INTO identity.account_erasure_receipts(deletion_id, service, erased_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (deletion_id, service) DO NOTHING`,
        [deletion.id, validService, now],
      );

      const { total } = (
        await client.query<{ total: number }>(
          'SELECT count(*)::int AS total FROM identity.account_erasure_receipts WHERE deletion_id = $1',
          [deletion.id],
        )
      ).rows[0];

      if (total < ERASURE_SERVICES.length) return;

      if (account) {
        // Pending incoming parent requests have guardian_id NULL, so the account cascade skips them.
        await client.query(
          `DELETE FROM identity.guardian_links
           WHERE guardian_email = $1 AND guardian_id IS NULL AND status = 'PENDING'`,
          [account.email],
        );

        await client.query('DELETE FROM identity.email_challenges WHERE email = $1', [
          account.email,
        ]);

        // Saved replies to admin retries hold the display name; the audit rows keep only ids.
        await client.query('DELETE FROM identity.user_moderation_idempotency WHERE target_id = $1', [
          accountId,
        ]);

        // Existing cascades delete sessions, refresh tokens, linked guardian rows/consents and teacher rows.
        await client.query('DELETE FROM identity.accounts WHERE id = $1', [accountId]);
      }

      await client.query(
        `UPDATE identity.account_deletions
         SET status = 'DONE', finished_at = $2
         WHERE id = $1 AND status = 'ERASING'`,
        [deletion.id, now],
      );
    });
  }
}
