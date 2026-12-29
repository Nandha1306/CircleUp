import { createMediaPool } from '../services/media/src/database.js';
import { migrateMedia } from '../services/media/src/migrate.js';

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
        const applied = await migrateMedia(pool);

        console.log(
          applied.length
            ? `Media migrations applied: ${applied.join(', ')}.`
            : 'Media migrations already applied.',
        );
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
