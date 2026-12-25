import pg from 'pg';

/** Create the PostgreSQL pool; connection settings come from the PG environment variables. */
export function createMediaPool() {
  return new pg.Pool({
    max: 10,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10000,
    statement_timeout: 10000,
  });
}
