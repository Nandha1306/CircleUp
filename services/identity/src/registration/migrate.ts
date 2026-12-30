// Reusable migration entry point; no migration runs implicitly when the HTTP server starts.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pool } from 'pg';

/** Apply missing Identity schema versions once in the dedicated database, rolling back the whole migration on failure. */
export async function migrateIdentity(pool: Pool): Promise<void> {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const database = (await client.query<{ name: string }>('SELECT current_database() AS name'))
      .rows[0].name;

    if (database !== 'circleup_identity') {
      throw new Error('Identity migrations require circleup_identity');
    }

    // Serialize migration runners so simultaneous deploys cannot apply the same version twice.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('identity:migrations',0))");

    await client.query(`CREATE SCHEMA IF NOT EXISTS identity;
      CREATE TABLE IF NOT EXISTS identity.schema_migrations(version integer PRIMARY KEY)`);

    const migrations = [
      '001_identity_registration.sql',
      '002_identity_sessions.sql',
      '003_identity_event_outbox.sql',
      '004_admin_mfa.sql',
      '005_scoped_policy.sql',
      '006_guardian_links.sql',
      '007_teachers.sql',
      '008_admin_users.sql',
      '009_account_deletions.sql',
      '010_adult_notices.sql',
      '011_guardian_replacement.sql',
    ];

    for (const [index, file] of migrations.entries()) {
      const version = index + 1;

      const applied = await client.query(
        'SELECT version FROM identity.schema_migrations WHERE version=$1',
        [version],
      );

      if (applied.rowCount) continue;

      const location = process.env.IDENTITY_MIGRATIONS_DIR
        ? join(process.env.IDENTITY_MIGRATIONS_DIR, file)
        : new URL(`../../migrations/${file}`, import.meta.url);

      await client.query(readFileSync(location, 'utf8'));
      await client.query('INSERT INTO identity.schema_migrations VALUES ($1)', [version]);
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
