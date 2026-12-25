import pg from 'pg';
import { migrateDomain } from './domain-migrate.js';
import type { DomainProducer } from './producer.js';

/** Explicit migrations never run implicitly on API or publisher startup. */
async function main(): Promise<void> {
  const source = process.argv[2] as DomainProducer;

  if (!['groups', 'location', 'calls'].includes(source)) {
    throw new Error('Domain required');
  }

  const url =
    source === 'groups'
      ? process.env.DATABASE_URL
      : process.env[`${source.toUpperCase()}_DATABASE_URL`];

  if (!url) throw new Error('Domain database URL missing');

  const pool = new pg.Pool({
    connectionString: url,
    connectionTimeoutMillis: 2000,
    statement_timeout: 10_000
  });

  try {
    await migrateDomain(pool, source);
    console.log(source + ' migrations are current');
  } finally {
    await pool.end();
  }
}

void main().catch(() => {
  console.error('Domain migration failed; check configuration and schema');
  process.exitCode = 1;
});
