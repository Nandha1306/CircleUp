import type { Pool, PoolClient } from 'pg';

// Keep policy, audit, receipts and events on the same connection and commit.
export async function transaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>
) {
  const client = await pool.connect();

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

// Shared reservation locks permit concurrent groups; policy edits take the
// exclusive form so a committed limit change cannot race a stale reservation.
export async function lockPolicies(client: PoolClient, edit = false) {
  await client.query(
    `SELECT pg_advisory_xact_lock${edit ? '' : '_shared'}(hashtextextended('media:policies', 0))`
  );
}
