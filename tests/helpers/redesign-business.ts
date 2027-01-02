import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { vi } from 'vitest';
import type { startLocalProviders } from '../../scripts/local/providers';
import { createService } from '../../packages/server';
import { register as eventsRoutes } from '../../services/events/src/routes';
import { EventMembership } from '../../services/events/src/membership';
import { register as expenseRoutes } from '../../services/expenses/src/routes';
import { migrateExpenses } from '../../services/expenses/src/migrate';
import { register as adminRoutes } from '../../services/admin/src/routes';

/** Actual services and isolated schemas; authentication and Groups mTLS are not replaced. */
export async function startRedesignBusiness(env: Awaited<ReturnType<typeof startLocalProviders>>) {
  const pools: { schema: string; pool: pg.Pool }[] = [];
  const apps: FastifyInstance[] = [];
  const peer = new EventMembership('localhost:' + env.membershipPort, env.memberTls);

  async function close() {
    await Promise.all(apps.map(app => app.close()));
    peer.close();
    for (const { schema, pool } of pools) {
      try { await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
      finally { await pool.end(); }
    }
  }

  try {
    const services: Record<string, FastifyInstance> = {};
    for (const service of ['events', 'expenses', 'admin'] as const) {
      const schema = 'redesign_' + service + '_' + randomUUID().replaceAll('-', '');
      const url = new URL(process.env.MEDIA_TEST_URL!);
      const setup = new pg.Pool({ connectionString: url.href });
      try { await setup.query(`CREATE SCHEMA "${schema}"`); }
      finally { await setup.end(); }
      url.searchParams.set('options', '-csearch_path=' + schema);
      const pool = new pg.Pool({ connectionString: url.href });
      pools.push({ schema, pool });

      if (service === 'expenses') {
        await migrateExpenses(pool);
        vi.stubEnv('EXPENSES_DATABASE_URL', url.href);
        vi.stubEnv('EXPENSES_GROUPS_TARGET', 'localhost:' + env.membershipPort);
        vi.stubEnv('EXPENSES_GROUPS_TLS_DIR', env.memberTls);
      } else {
        for (const file of readdirSync(`services/${service}/migrations`).filter(name => name.endsWith('.sql')).sort()) {
          await pool.query(readFileSync(`services/${service}/migrations/${file}`, 'utf8'));
        }
      }

      const app = createService(service, app => {
        if (service === 'events') eventsRoutes(app, pool, peer);
        else if (service === 'expenses') expenseRoutes(app, { pool });
        else adminRoutes(app, { pool });
      });
      apps.push(app);
      services[service] = app;
      await app.ready();
    }

    const urls: Record<string, string> = {};
    for (const [name, app] of Object.entries(services)) {
      urls[name] = (await app.listen({ host: env.fixtureHost, port: 0 }))
        .replace('http:', 'https:').replace('0.0.0.0', '127.0.0.1');
    }
    return { urls, close };
  } catch (error) {
    await close();
    throw error;
  }
}
