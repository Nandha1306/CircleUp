import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Pool } from 'pg';
import { createMediaPool } from './database.js';

/** Apply the SQL files Media has not recorded yet, all in one transaction; returns their numbers. */
export async function migrateMedia(pool: Pool): Promise<number[]> {
  const directory = process.env.MEDIA_MIGRATIONS_DIR ?? 'services/media/migrations';
  const client = await pool.connect();
  const applied: number[] = [];

  try {
    // Keep a wrong address from creating Media tables in an unrelated database.
    const { rows: [database] } = await client.query('SELECT current_database() AS name');
    if (database.name !== 'circleup_media') {
      throw new Error('Migrations require the dedicated circleup_media database');
    }

    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('media:migrations', 0))");
    await client.query(`CREATE SCHEMA IF NOT EXISTS media;
      CREATE TABLE IF NOT EXISTS media.schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);

    // Append migrations; do not replay or rewrite an already applied schema.
    for (const file of readdirSync(directory).filter(name => /^\d+.*\.sql$/.test(name)).sort()) {
      const version = parseInt(file, 10);
      const done = await client.query('SELECT 1 FROM media.schema_migrations WHERE version=$1', [version]);

      if (done.rowCount) continue;
      await client.query(readFileSync(join(directory, file), 'utf8'));
      await client.query('INSERT INTO media.schema_migrations(version) VALUES ($1)', [version]);
      applied.push(version);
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

/** Migrate the database the PG environment variables point at. */
async function main(): Promise<void> {
  const pool = createMediaPool();

  try {
    const applied = await migrateMedia(pool);
    console.log(applied.length ? `Applied ${applied.join(', ')}` : 'media migrations are current');
  } catch (error) {
    // Never print connection strings or server error payloads.
    console.error('Media migration failed', (error as { code?: string }).code ?? '');
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

// Run the migration only when this file is executed directly.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
