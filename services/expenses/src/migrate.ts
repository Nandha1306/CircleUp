import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import type pg from 'pg';
import { createExpensePool } from './db.js';

/** Apply any SQL migration files not yet recorded, all in one transaction. */
export async function migrateExpenses(pool: pg.Pool) {
  const directory =
    process.env.EXPENSES_MIGRATIONS_DIR ??
    fileURLToPath(new URL('../migrations/', import.meta.url));

  const files = (await readdir(directory)).filter(name => /^\d+.*\.sql$/.test(name)).sort();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Stop two instances from migrating at the same time.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('circleup_expenses_migrations'))");
    await client.query('CREATE TABLE IF NOT EXISTS expense_migrations (name text PRIMARY KEY)');

    for (const file of files) {
      const exists = await client.query('SELECT 1 FROM expense_migrations WHERE name=$1', [file]);
      if (exists.rowCount) continue;
      await client.query(await readFile(join(directory, file), 'utf8'));
      await client.query('INSERT INTO expense_migrations(name) VALUES ($1)', [file]);
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// Run the migration only when this file is executed directly.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pool = createExpensePool();

  try {
    await migrateExpenses(pool);
  } finally {
    await pool.end();
  }
}
