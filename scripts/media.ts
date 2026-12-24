import { readFileSync } from 'node:fs';
import { createMediaPool } from '../services/media/src/database.js';

/** Run the chosen Media command: demo, database check or migration. */
async function main() {
  const action = process.argv[2];

  if (action === 'demo') {
    if (process.env.NODE_ENV === 'production')
      throw new Error('Media demo cannot run in production');
    process.env.CIRCLEUP_LOCAL = '1';
    process.env.MEDIA_DEMO_MODE = '1';
    await import('../services/media/src/server.js');
  } else if (action === 'check' || action === 'migrate') {
    const pool = createMediaPool();
    pool.on('error', () => console.error('Media database connection failed'));

    try {
      const result = await pool.query(
        'SELECT current_database() AS database, current_user AS username',
      );

      console.log('Connected:', result.rows[0]);

      if (action === 'migrate') {
        // Keep a wrong .env from creating Media tables in an unrelated database.
        if (result.rows[0].database !== 'circleup_media') {
          throw new Error('Migrations require the dedicated circleup_media database');
        }

        const client = await pool.connect();

        try {
          await client.query('BEGIN');

          await client.query(
            "SELECT pg_advisory_xact_lock(hashtextextended('media:migrations', 0))",
          );

          await client.query(`CREATE SCHEMA IF NOT EXISTS media;
            CREATE TABLE IF NOT EXISTS media.schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);

          // Append migrations; do not replay or rewrite an already applied schema.
          const appliedNow: number[] = [];

          for (const [version, file] of [
            [1, '001-reservations.sql'],
            [2, '002-policies.sql'],
            [3, '003-upload-completion.sql'],
            [4, '004-image-worker.sql'],
            [5, '005-album-pagination.sql'],
            [6, '006_policy_history.sql'],
            [7, '007-photo-deletion.sql'],
            [8, '008-media-folders.sql'],
          ] as const) {
            const applied = await client.query(
              'SELECT version FROM media.schema_migrations WHERE version = $1',
              [version],
            );

            if (applied.rowCount) continue;
            await client.query(readFileSync(`services/media/migrations/${file}`, 'utf8'));

            await client.query('INSERT INTO media.schema_migrations(version) VALUES ($1)', [
              version,
            ]);

            appliedNow.push(version);
          }

          await client.query('COMMIT');

          console.log(
            appliedNow.length
              ? `Media migrations applied: ${appliedNow.join(', ')}.`
              : 'Media migrations already applied.',
          );
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally {
          client.release();
        }
      }
    } catch (error) {
      // Never print connection strings, passwords or server error payloads.
      const code =
        error && typeof error === 'object' && 'code' in error
          ? String(error.code)
          : 'CONFIGURATION_ERROR';

      console.error(
        `Media database ${action} failed (${code}). Check .env.local, server availability and database permissions.`,
      );

      process.exitCode = 1;
    } finally {
      await pool.end();
    }
  } else {
    throw new Error('Choose check, migrate or demo');
  }
}

void main().catch(() => {
  console.error('Media command failed. Check database setup and development configuration.');
  process.exitCode = 1;
});
