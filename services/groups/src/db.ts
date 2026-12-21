import pg from 'pg';

const { Pool } = pg;

let pool: pg.Pool | undefined;

// Reuse one bounded pool per process, opening connections only on demand.
export function getPool(): pg.Pool {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;

    if (!connectionString) {
      throw new Error('DATABASE_URL is required');
    }

    pool = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });
  }

  return pool;
}

export async function checkDatabaseConnection() {
  await getPool().query(
    'SELECT g.id,m.role,i.token_hash FROM groups g, memberships m, group_invites i LIMIT 0',
  );
  await policy();
}
export async function policy() {
  const {
    rows: [row],
  } = await getPool().query(
    'SELECT min_size,max_size,min_age,max_age,revision FROM group_policy WHERE singleton',
  );
  if (!row) throw new Error('Group policy unavailable');
  return row;
}
