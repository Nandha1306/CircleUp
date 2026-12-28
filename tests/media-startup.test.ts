import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Runs the real server.ts; only its network-facing dependencies are replaced.
const app = vi.hoisted(() => ({
  get: vi.fn(),
  addHook: vi.fn(),
  listen: vi.fn(),
  close: vi.fn(),
  log: { error: vi.fn() },
}));

vi.mock('../packages/server/index.js', () => ({ createService: () => app }));

vi.mock('../services/media/src/database.js', () => ({
  createMediaPool: () => ({
    query: async () => ({ rows: [], rowCount: 0 }),
    on: vi.fn(),
    end: vi.fn(),
  }),
}));

vi.mock('../services/media/src/s3-objects.js', () => ({
  S3PrivateObjects: class {
    ready = async () => {};
    close = () => {};
  },
}));

vi.mock('../services/media/src/outbox.js', () => ({
  ValkeyEvents: class {
    close = async () => {};
  },
  OutboxDispatcher: class {
    ready = async () => {};
    flush = async () => {};
  },
}));

vi.mock('../services/media/src/membership-grpc.js', () => ({
  GrpcMembership: class {
    ready = async () => {};
    membership = async () => {};
    close = () => {};
  },
}));

beforeEach(() => {
  vi.stubEnv('MEDIA_S3_ENDPOINT', 'https://storage.invalid');
  vi.stubEnv('MEDIA_ADMIN_GRPC_ADDRESS', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.clearAllMocks();
});

/** Start the server and return the paths it registered. */
async function boot(env: Record<string, string>) {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  await import('../services/media/src/server.js');

  expect(app.listen).toHaveBeenCalled();
  return app.get.mock.calls.map(([path]) => path);
}

it('starts a connected production server without publishing Swagger', async () => {
  const paths = await boot({
    CIRCLEUP_LOCAL: '0',
    NODE_ENV: 'production',
    MEDIA_DEMO_MODE: '0',
    MEMBER_JWT_PUBLIC_KEY_FILE: 'unused',
    MEDIA_VALKEY_URL: 'rediss://valkey.invalid:6379',
    MEDIA_GROUPS_GRPC_ADDRESS: 'groups.invalid:9102',
  });

  expect(paths).not.toContain('/docs');
  expect(paths).not.toContain('/openapi.json');
});

it('publishes Swagger in local demo mode', async () => {
  const paths = await boot({
    CIRCLEUP_LOCAL: '1',
    NODE_ENV: 'test',
    MEDIA_DEMO_MODE: '1',
    MEMBER_JWT_PUBLIC_KEY_FILE: '',
    MEDIA_VALKEY_URL: '',
    MEDIA_GROUPS_GRPC_ADDRESS: '',
  });

  expect(paths).toContain('/docs');
});
