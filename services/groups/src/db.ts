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

/** Readiness check: the tables and the group policy are usable. */
export async function checkDatabaseConnection() {
  await getPool().query(
    'SELECT g.id,m.role,i.token_hash,i.email_queued_at FROM groups g, memberships m, group_invites i, member_blocks b, class_location_consents c LIMIT 0',
  );

  await policy();

  const { rows: [chat] } = await getPool().query(
    `SELECT settings->>'chatEnabled' AS enabled FROM group_effective_policy(NULL,NULL)`,
  );

  if (chat?.enabled !== 'true' && chat?.enabled !== 'false') {
    throw new Error('Group chat policy migration is unavailable');
  }
}

/** The size and age limits in force for a region and organization. */
export async function policy(region?: string, organization?: string) {
  const {
    rows: [row],
  } = await getPool().query(
    `SELECT (settings->>'groupMin')::int AS min_size,(settings->>'groupMax')::int AS max_size,
    (settings->>'joinAgeMin')::int AS min_age,(settings->>'joinAgeMax')::int AS max_age,revision
    FROM group_effective_policy($1,$2)`,
    [region ?? null, organization ?? null],
  );

  if (!row) throw new Error('Group policy unavailable');

  return row;
}
