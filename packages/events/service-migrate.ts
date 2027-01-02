import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pool } from 'pg';

/** Services that had SQL files but no command to apply them outside the local app. */
export type MigratedService = 'admin' | 'events' | 'notifications';

/**
 * Apply every SQL file the ledger does not list yet, in name order and all in one transaction.
 * `appliedThrough` only records the files up to that name, for a database whose files were run by hand.
 */
export async function migrateService(
  pool: Pool,
  service: MigratedService,
  appliedThrough?: string,
): Promise<string[]> {
  const directory =
    process.env[`${service.toUpperCase()}_MIGRATIONS_DIR`] ?? `services/${service}/migrations`;
  const files = readdirSync(directory).filter(name => /^\d+.*\.sql$/.test(name)).sort();

  if (appliedThrough && !files.includes(appliedThrough)) throw new Error('Unknown migration file');

  const ledger = `${service}_schema_migrations`;
  const applied: string[] = [];
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // A wrong address must not create these tables in another service's database.
    const expected = process.env[`${service.toUpperCase()}_DATABASE_NAME`] ?? `circleup_${service}`;
    const { rows: [database] } = await client.query('SELECT current_database() AS name');
    if (database.name !== expected) throw new Error('Migration database does not match its service');

    // Stop two instances from migrating at the same time.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [service + ':migrations']);
    await client.query(`CREATE TABLE IF NOT EXISTS ${ledger}(name text PRIMARY KEY)`);

    for (const file of files) {
      if ((await client.query(`SELECT 1 FROM ${ledger} WHERE name=$1`, [file])).rowCount) continue;

      if (!appliedThrough || file > appliedThrough) {
        // This runner owns the transaction, so a file's own BEGIN and COMMIT lines are dropped.
        await client.query(
          readFileSync(join(directory, file), 'utf8').replace(/^\s*(?:BEGIN|COMMIT);\s*$/gim, ''),
        );
        applied.push(file);
      }

      await client.query(`INSERT INTO ${ledger}(name) VALUES($1)`, [file]);
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  return applied;
}
