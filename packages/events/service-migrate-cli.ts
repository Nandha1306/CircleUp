import pg from 'pg';
import { migrateService, type MigratedService } from './service-migrate.js';

/** `migrate.mjs <service> [last file already applied by hand]`; never runs on server startup. */
async function main(): Promise<void> {
  const [service, appliedThrough] = process.argv.slice(2);

  if (!['admin', 'events', 'notifications'].includes(service)) throw new Error('Service required');

  const connectionString =
    service === 'notifications'
      ? process.env.DATABASE_URL
      : process.env[`${service.toUpperCase()}_DATABASE_URL`];

  if (!connectionString) throw new Error('Database URL missing');

  const pool = new pg.Pool({
    connectionString,
    connectionTimeoutMillis: 2000,
    statement_timeout: 10_000,
  });

  try {
    const applied = await migrateService(pool, service as MigratedService, appliedThrough);
    console.log(applied.length ? `Applied ${applied.join(', ')}` : service + ' migrations are current');
  } finally {
    await pool.end();
  }
}

// PostgreSQL error codes are safe to print; its messages can quote data.
void main().catch(error => {
  console.error('Migration failed; check the service, address and permissions', error?.code ?? '');
  process.exitCode = 1;
});
