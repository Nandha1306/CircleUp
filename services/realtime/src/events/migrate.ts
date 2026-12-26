import { migrateRealtime, realtimePool } from './database.js';

/** Apply Realtime's schema as a one-off command, never implicitly during event delivery. */
async function main(): Promise<void> {
  const pool = realtimePool();
  pool.on('error', () => console.error('Realtime migration database unavailable'));

  try {
    await migrateRealtime(pool);
    console.log('Realtime event migration is current');
  } finally {
    await pool.end();
  }
}

void main().catch(() => {
  console.error(
    'Realtime migration failed; check its dedicated database and permissions'
  );

  process.exitCode = 1;
});
