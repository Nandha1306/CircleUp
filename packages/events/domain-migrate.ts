import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pool } from 'pg';
import type { DomainProducer } from './producer.js';

/** Apply additive owner migrations, adopting pre-ledger schemas only after probing their shape. */
export async function migrateDomain(pool: Pool, source: DomainProducer): Promise<void> {
  const directory =
    process.env[`${source.toUpperCase()}_MIGRATIONS_DIR`] ??
    `services/${source}/migrations`;

  const ledger = `${source}_schema_migrations`;

  const probes: Record<number, string> =
    source === 'groups'
      ? {
          1: 'SELECT g.id,m.user_id,p.min_size FROM groups g,memberships m,group_policy p LIMIT 0',
          2: 'SELECT id,token_hash,decision FROM group_invites LIMIT 0',
          3: 'SELECT p.revision,h.policy_values FROM group_policy p,group_policy_history h LIMIT 0',
          4: 'SELECT id,lease_token,next_attempt_at FROM group_event_outbox LIMIT 0',
        }
      : source === 'calls'
        ? {}
        : {
            1: 'SELECT s.id,p.position,r.fingerprint,a.settings,o.payload FROM location_shares s,location_pins p,location_requests r,location_audit a,location_outbox o LIMIT 0',
            3: 'SELECT id,lease_token,next_attempt_at FROM location_event_outbox LIMIT 0',
            5: 'SELECT share_id,group_id,owner_id,pin_id,destination,event_id FROM location_arrival_alerts LIMIT 0',
          };

  const markers =
    source === 'groups'
      ? {
          1: 'groups',
          2: 'group_invites',
          3: 'group_policy_history',
          4: 'group_event_outbox'
        }
      : source === 'calls'
        ? {}
        : { 1: 'location_shares', 3: 'location_event_outbox', 5: 'location_arrival_alerts' };

  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const expected =
      process.env[`${source.toUpperCase()}_DATABASE_NAME`] ?? `circleup_${source}`;

    if (
      (await client.query('SELECT current_database() AS name')).rows[0].name !== expected
    ) {
      throw new Error('Domain migration database does not match configured owner');
    }

    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      source + ':migrations'
    ]);

    await client.query(
      `CREATE TABLE IF NOT EXISTS ${ledger}(version integer PRIMARY KEY)`
    );

    for (const file of readdirSync(directory)
      .filter(name => /^\d+.*\.sql$/.test(name))
      .sort()) {
      const version = Number(file.split('_')[0]);

      if (
        (await client.query(`SELECT version FROM ${ledger} WHERE version=$1`, [version]))
          .rowCount
      ) {
        continue;
      }

      const marker = markers[version as keyof typeof markers];

      const exists =
        marker &&
        (await client.query('SELECT to_regclass($1) AS name', [marker])).rows[0].name;

      if (exists) {
        await client.query(probes[version]);
      } else {
        // Historical files own BEGIN/COMMIT; this runner supplies their enclosing atomic transaction.
        const sql = readFileSync(join(directory, file), 'utf8')
          .replace(/^\s*(?:--[^\n]*\n\s*)*BEGIN;/, '')
          .replace(/COMMIT;\s*$/, '');

        await client.query(sql);
      }

      await client.query(`INSERT INTO ${ledger} VALUES($1)`, [version]);
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
