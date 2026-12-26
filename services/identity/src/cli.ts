// Commands load configuration via Node's --env-file; sensitive values never become CLI arguments.
import { createIdentityPool } from './registration/database.js';
import { migrateIdentity } from './registration/migrate.js';

/** Run the requested migrate/demo command, refusing production fixtures and closing migration connections. */
async function main() {
  const action = process.argv[2];

  if (action === 'demo') {
    if (process.env.NODE_ENV === 'production') throw new Error('Demo is forbidden in production');
    process.env.CIRCLEUP_LOCAL = '1';
    process.env.IDENTITY_DEMO_MODE = '1';
    await import('./server.js');
  } else if (action === 'migrate') {
    const pool = createIdentityPool();

    pool.on('error', () => console.error('Identity database connection failed'));

    try {
      await migrateIdentity(pool);
      console.log('Identity migration is current');
    } finally {
      await pool.end();
    }
  } else throw new Error('Choose migrate or demo');
}

void main().catch(() => {
  // Avoid exposing the connection string or raw PostgreSQL error in setup output.
  console.error(
    'Identity command failed. Check action, local configuration, database and migrations.',
  );

  process.exitCode = 1;
});
