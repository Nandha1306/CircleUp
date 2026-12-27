import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { enqueueBecameAdult } from '../events/repository.js';
import { ADULT_AGE, isAdult } from './rules.js';

const BATCH_SIZE = 100;

/**
 * Announce members who had a parent request or link and are now adults.
 * Each account is announced once, however often or in how many processes this runs.
 */
export async function announceNewAdults(
  pool: Pool,
  now: number = Date.now(),
): Promise<number> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Skip a member who asked for deletion: the 7-day wait leaves time to deliver events already queued.
    const { rows: candidates } = await client.query<{ id: string; dateOfBirth: string }>(
      `SELECT a.id, a.date_of_birth::text AS "dateOfBirth"
       FROM identity.accounts a
       WHERE a.date_of_birth <= $1::date - make_interval(years => $2)
         AND NOT a.suspended
         AND EXISTS (SELECT 1 FROM identity.guardian_links l WHERE l.child_id = a.id)
         AND NOT EXISTS (SELECT 1 FROM identity.adult_notices n WHERE n.account_id = a.id)
         AND NOT EXISTS (
           SELECT 1 FROM identity.account_deletions d
           WHERE d.account_id = a.id AND d.status IN ('SCHEDULED', 'ERASING')
         )
       ORDER BY a.id
       LIMIT $3
       FOR UPDATE OF a SKIP LOCKED`,
      [new Date(now).toISOString().slice(0, 10), ADULT_AGE, BATCH_SIZE],
    );

    let announced = 0;

    for (const { id, dateOfBirth } of candidates) {
      // The SQL only narrows the list; the shared rule decides.
      if (!isAdult(dateOfBirth, now)) continue;

      const eventId = randomUUID();
      const recorded = await client.query(
        `INSERT INTO identity.adult_notices(account_id, event_id, recorded_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (account_id) DO NOTHING`,
        [id, eventId, new Date(now)],
      );

      // Another worker may have finished this account after our list was read.
      if (!recorded.rowCount) continue;

      await enqueueBecameAdult(client, {
        id: eventId,
        type: 'member.became_adult',
        version: 1,
        source: 'identity',
        occurredAt: new Date(now).toISOString(),
        subject: id,
        requestId: randomUUID(),
        data: { userId: id },
      });

      announced += 1;
    }

    await client.query('COMMIT');

    return announced;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
