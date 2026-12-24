import { spawnSync } from 'node:child_process';

// Credentials are inherited in the process environment, never command arguments.
const result = spawnSync(
  process.execPath,
  [
    'node_modules/vitest/vitest.mjs',
    'run',
    'tests/media-db.test.ts',
    'tests/media-upload-db.test.ts',
    'tests/media-outbox-db.test.ts',
    'tests/media-worker-db.test.ts',
    'tests/media-album-db.test.ts',
    'tests/media-delete-db.test.ts',
    'tests/media-folders-db.test.ts',
    'tests/media-folder-pagination-db.test.ts',
  ],
  {
    stdio: 'inherit',
    env: { ...process.env, MEDIA_DB_TEST: '1' },
  },
);

process.exitCode = result.status ?? 1;
