// Identity uses its own connection string; never fall back to another service's default database.
import pg from 'pg';

/** Create a reusable Identity-only pool with bounded connection waits, query times and idle lifetime. */
export function createIdentityPool(connectionString = process.env.IDENTITY_DATABASE_URL): pg.Pool {
  if (!connectionString) throw new Error('IDENTITY_DATABASE_URL is required');

  return new pg.Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10_000,
    statement_timeout: 10_000,
  });
}
