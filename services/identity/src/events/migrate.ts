import { createIdentityPool } from '../registration/database.js';
import { migrateIdentity } from '../registration/migrate.js';

/** Image one-off migration entry point; workers never migrate implicitly. */
const pool = createIdentityPool();
pool.on('error', () => console.error('Identity migration database unavailable'));

try {
  await migrateIdentity(pool);
  console.log('Identity migration is current');
} catch {
  console.error('Identity event migration failed');
  process.exitCode = 1;
} finally {
  await pool.end();
}
