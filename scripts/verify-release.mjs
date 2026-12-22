import { execFileSync, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import pg from 'pg';

// This runner owns a separate loopback-only Compose project. Never load application .env files.
const compose = ['compose', '-f', 'tests/integration/compose.yaml'];
execFileSync('docker', [...compose, 'up', '-d', '--wait'], { stdio: 'inherit', timeout: 120_000 });
const base = 'postgres://integration:local-integration-only@127.0.0.1:35433/';
const databases = ['circleup_groups', 'circleup_location', 'circleup_realtime', 'circleup_media_member', 'circleup_notifications'];
const pool = new pg.Pool({ connectionString: base + 'circleup_identity' });
try {
  for (const name of databases) {
    if (!(await pool.query('SELECT 1 FROM pg_database WHERE datname=$1', [name])).rowCount) {
      // Names come exclusively from the fixed local inventory above.
      await pool.query('CREATE DATABASE "' + name + '"');
    }
  }
} finally { await pool.end(); }
const environment = {
  ...process.env,
  IDENTITY_DATABASE_URL: base + 'circleup_identity', GROUPS_TEST_URL: base + 'circleup_groups',
  LOCATION_TEST_URL: base + 'circleup_location', REALTIME_DATABASE_URL: base + 'circleup_realtime',
  MEDIA_TEST_URL: base + 'circleup_media_member', NOTIFICATIONS_TEST_URL: base + 'circleup_notifications',
  EVENTS_VALKEY_URL: 'redis://127.0.0.1:36379', REALTIME_TICKETS_URL: 'redis://127.0.0.1:36379/1',
  REALTIME_REPLAY_URL: 'redis://127.0.0.1:36379/2', EVENTS_LOCAL_FIXTURE: '1', REALTIME_LOCAL_FIXTURE: '1',
  A05_FULL_TEST: '1', RELEASE_MEMBER_TEST: '1', RELEASE_GATEWAY_TEST: '1',
  RELEASE_BROWSER_TEST: process.env.INTEGRATION_BROWSER === '0' ? '0' : '1',
};
const result = spawnSync(process.execPath, [resolve('node_modules/vitest/vitest.mjs'), 'run',
  'tests/a05-complete.test.ts', 'tests/a06-providers.test.ts', 'tests/release-member-integration.test.ts',
  '--maxWorkers=1'], { env: environment, stdio: 'inherit' });
process.exitCode = result.status ?? 1;
console.log('Local test databases remain in circleup-release-e2e. Stop with docker compose -f tests/integration/compose.yaml down.');
