import pg from 'pg';

const { Pool } = pg;

let pool: pg.Pool | undefined;

/** Create the shared PostgreSQL pool on first use. */
export function getPool(): pg.Pool {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;

    if (!connectionString) {
      throw new Error('DATABASE_URL is not configured');
    }

    pool = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
      query_timeout: 5000,
    });

    pool.on('error', () => {
      console.error('Unexpected idle database connection error');
    });
  }

  return pool;
}

/** Fail readiness if the notification tables are missing. */
export async function checkDatabaseReady(): Promise<void> {
  // PostgreSQL resolves each table and column without reading customer rows.
  await getPool().query(`
    SELECT n.is_read, n.event_id, n.push_due, p.muted_group_ids, d.platform, j.member_id, j.group_id, j.state
    FROM notifications n, notification_preferences p, notification_devices d,
         notification_delivery j, payment_reminder_receipts r LIMIT 0`);
  await getPool().query('SELECT child_id,guardian_id,created_at FROM notification_parent_locks LIMIT 0');
}

/** Close the pool on shutdown. */
export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = undefined;
  }
}
