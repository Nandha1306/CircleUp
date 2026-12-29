import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { createService } from '../packages/server/index.js';
import { register } from '../services/notifications/src/routes.js';

import {
  checkDatabaseReady,
  closePool,
} from '../services/notifications/src/db.js';

import {
  listNotifications,
  unreadCount,
} from '../services/notifications/src/repositories/notification.repository.js';

// Replace database operations with controlled test functions.
vi.mock('../services/notifications/src/db.js', () => ({
  closePool: vi.fn(),
  checkDatabaseReady: vi.fn(),
}));

// Test HTTP routing independently of PostgreSQL queries.
vi.mock(
  '../services/notifications/src/repositories/notification.repository.js',
  () => ({
    listNotifications: vi.fn(),
    unreadCount: vi.fn(),
  })
);
const USER_ID =
  '11111111-1111-4111-8111-111111111111';

const sampleNotification = {
  id: 'a0941bcd-2bca-44c1-a251-85fd8f37b633',
  kind: 'invite.created',
  title: 'You have been invited to a group',
  createdAt: '2026-12-17T15:25:20.966503Z',
  read: false,
};

describe('Notifications Service', () => {
  let app: ReturnType<typeof createService>;

  // Create an isolated application before every test.
  beforeEach(() => {
    vi.resetAllMocks();

    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('NODE_ENV', 'test');

    vi.mocked(closePool).mockResolvedValue(undefined);

    vi.mocked(checkDatabaseReady)
      .mockResolvedValue(undefined);

    vi.mocked(listNotifications).mockResolvedValue({
      items: [sampleNotification],
    });

    app = createService(
      'notifications',
      register,
      checkDatabaseReady
    );
  });

  // Release resources and restore environment variables.
  afterEach(async () => {
    try {
      await app.close();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('returns notifications successfully', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/v1/notifications',
    });

    expect(response.statusCode).toBe(200);

    expect(response.json()).toEqual({
      items: [sampleNotification],
    });

    expect(listNotifications).toHaveBeenCalledWith(
      USER_ID,
      25,
      undefined
    );
  });

  it('returns only the signed-in user unread count and never caches it', async () => {
    vi.mocked(unreadCount).mockResolvedValue(7);
    const response = await app.inject('/v1/notifications/unread-count');

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ count: 7 });
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect(unreadCount).toHaveBeenCalledWith(USER_ID);
  });

  it('returns unavailable when unread count cannot be read', async () => {
    vi.mocked(unreadCount).mockRejectedValue(new Error('private database error'));
    const response = await app.inject('/v1/notifications/unread-count');

    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain('private database error');
  });

  it('accepts a valid limit', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/v1/notifications?limit=2',
    });

    expect(response.statusCode).toBe(200);

    expect(listNotifications).toHaveBeenCalledWith(
      USER_ID,
      2,
      undefined
    );
  });

  it.each(['0', '-1', '101', 'abc', '1.5'])(
    'rejects invalid limit %s',
    async (limit) => {
      const response = await app.inject({
        method: 'GET',
        url: `/v1/notifications?limit=${limit}`,
      });

      expect(response.statusCode).toBe(400);
      expect(listNotifications).not.toHaveBeenCalled();
    }
  );

  it('rejects an invalid cursor', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/v1/notifications?cursor=invalid',
    });

    expect(response.statusCode).toBe(400);
    expect(listNotifications).not.toHaveBeenCalled();
  });

  it('passes a valid cursor to the repository', async () => {
    const cursor = {
      createdAt: sampleNotification.createdAt,
      id: sampleNotification.id,
    };

    const encodedCursor = Buffer.from(
      JSON.stringify(cursor)
    ).toString('base64url');

    const response = await app.inject({
      method: 'GET',
      url: `/v1/notifications?limit=2&cursor=${encodedCursor}`,
    });

    expect(response.statusCode).toBe(200);

    expect(listNotifications).toHaveBeenCalledWith(
      USER_ID,
      2,
      cursor
    );
  });

  it('returns 503 when notification retrieval fails', async () => {
    vi.mocked(listNotifications).mockRejectedValue(
      new Error('Database unavailable')
    );

    const response = await app.inject({
      method: 'GET',
      url: '/v1/notifications',
    });

    expect(response.statusCode).toBe(503);
  });

  it('reports readiness when the database is available', async () => {
    const response = await app.inject('/readyz');

    expect(response.statusCode).toBe(200);

    expect(response.json()).toEqual({
      service: 'notifications',
      status: 'ready',
    });

    expect(checkDatabaseReady).toHaveBeenCalledOnce();
  });

  it('reports not_ready when the database fails', async () => {
    vi.mocked(checkDatabaseReady).mockRejectedValue(
      new Error('Database unavailable')
    );

    const response = await app.inject('/readyz');

    expect(response.statusCode).toBe(503);

    expect(response.json()).toEqual({
      service: 'notifications',
      status: 'not_ready',
    });
  });

  it('remains healthy during a database failure', async () => {
    vi.mocked(checkDatabaseReady).mockRejectedValue(
      new Error('Database unavailable')
    );

    const response = await app.inject('/healthz');

    expect(response.statusCode).toBe(200);
    expect(response.json().status).toBe('ok');
    expect(checkDatabaseReady).not.toHaveBeenCalled();
  });

  it('rejects requests when local authentication is disabled', async () => {
    // Disable the development user after creating the test server.
    vi.stubEnv('CIRCLEUP_LOCAL', '0');

    const response = await app.inject({
      method: 'GET',
      url: '/v1/notifications',
    });

    expect(response.statusCode).toBe(401);
    expect(listNotifications).not.toHaveBeenCalled();
  });

  it('rejects the old notification route', async () => {
    const response = await app.inject('/notifications');

    expect(response.statusCode).toBe(404);
  });
});
