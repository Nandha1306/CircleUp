// Reusable migration entry point; no migration runs implicitly when the HTTP server starts.
import { readFileSync } from 'node:fs';
import type { Pool } from 'pg';

/** Apply missing Identity schema versions once in the dedicated database, rolling back the whole migration on failure. */
export async function migrateIdentity(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const database = (await client.query<{ name: string }>('SELECT current_database() AS name')).rows[0].name;
    if (database !== 'circleup_identity') throw new Error('Identity migrations require circleup_identity');
    // Serialize migration runners so simultaneous deploys do not both apply version 1.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('identity:migrations',0))");
    await client.query(`CREATE SCHEMA IF NOT EXISTS identity;
      CREATE TABLE IF NOT EXISTS identity.schema_migrations(version integer PRIMARY KEY)`);
    if (!(await client.query('SELECT version FROM identity.schema_migrations WHERE version=1')).rowCount) {
      await client.query(readFileSync(new URL('../../migrations/001_identity_registration.sql', import.meta.url), 'utf8'));
      await client.query('INSERT INTO identity.schema_migrations VALUES (1)');
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
