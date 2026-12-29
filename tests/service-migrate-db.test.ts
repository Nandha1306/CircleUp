import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import pg from 'pg';
import { expect, it, vi } from 'vitest';
import { migrateService } from '../packages/events/service-migrate.js';

// Needs a role that may create databases, because each run gets a fresh one.
it.skipIf(!process.env.GROUPS_TEST_URL).each(['admin', 'events', 'notifications'] as const)(
  'migrates %s once and adopts a database whose files were run by hand',
  async service => {
    const files = readdirSync(`services/${service}/migrations`).filter(name => name.endsWith('.sql')).sort();
    const name = 'migrate_' + randomUUID().replaceAll('-', '');
    const root = new pg.Pool({ connectionString: process.env.GROUPS_TEST_URL, max: 1 });
    const url = new URL(process.env.GROUPS_TEST_URL!);
    url.pathname = '/' + name;
    await root.query('CREATE DATABASE ' + name);
    const pool = new pg.Pool({ connectionString: url.href, max: 2 });

    try {
      await expect(migrateService(pool, service)).rejects.toThrow('does not match');
      vi.stubEnv(`${service.toUpperCase()}_DATABASE_NAME`, name);
      expect(await migrateService(pool, service)).toEqual(files);
      expect(await migrateService(pool, service)).toEqual([]);

      // Without a ledger the first file fails as a whole, unless the caller says what was applied.
      await pool.query(`DROP TABLE ${service}_schema_migrations`);
      await expect(migrateService(pool, service)).rejects.toThrow();
      await expect(migrateService(pool, service, 'missing.sql')).rejects.toThrow('Unknown');
      expect(await migrateService(pool, service, files.at(-1))).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      await pool.end();
      await root.query('DROP DATABASE ' + name);
      await root.end();
    }
  },
);
