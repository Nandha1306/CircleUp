import pg from 'pg';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Realtime owns a separate database; never fall back to Identity's connection string. */
export function realtimePool(url = process.env.REALTIME_DATABASE_URL): pg.Pool {
  if (!url) throw new Error('REALTIME_DATABASE_URL is required');

  return new pg.Pool({
    connectionString: url,
    max: 5,
    connectionTimeoutMillis: 2000,
    statement_timeout: 5000,
    idleTimeoutMillis: 10_000
  });
}

/** Serialize one-off migrations and record their version only after all statements succeed. */
export async function migrateRealtime(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const database = (await client.query('SELECT current_database() AS name')).rows[0]
      .name;

    if (database !== 'circleup_realtime') {
      throw new Error('Realtime requires circleup_realtime');
    }

    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('realtime:migrations',0))"
    );

    await client.query(`CREATE SCHEMA IF NOT EXISTS realtime;
      CREATE TABLE IF NOT EXISTS realtime.schema_migrations(version integer PRIMARY KEY)`);

    if (
      !(
        await client.query(
          'SELECT version FROM realtime.schema_migrations WHERE version=1'
        )
      ).rowCount
    ) {
      const location = process.env.REALTIME_MIGRATIONS_DIR
        ? join(process.env.REALTIME_MIGRATIONS_DIR, '001_revocation_receipts.sql')
        : new URL('../../migrations/001_revocation_receipts.sql', import.meta.url);

      await client.query(readFileSync(location, 'utf8'));
      await client.query('INSERT INTO realtime.schema_migrations VALUES(1)');
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
