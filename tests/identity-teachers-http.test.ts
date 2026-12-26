import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { AdminService } from '../services/identity/src/admin.js';
import { IdentityError } from '../services/identity/src/registration/errors.js';
import { register } from '../services/identity/src/routes.js';
import type { TeacherService } from '../services/identity/src/teachers.js';

function setup(options: { includeAdmin?: boolean; includeTeachers?: boolean } = {}) {
  const admin = {
    authorize: vi.fn().mockResolvedValue('admin-1'),
    elevate: vi.fn(),
  };
  const teachers = {
    list: vi.fn().mockResolvedValue([
      { id: 'teacher-1', email: 'ana@example.test', displayName: 'Ana' },
    ]),
    set: vi.fn().mockResolvedValue({
      id: 'teacher-1',
      email: 'ana@example.test',
      displayName: 'Ana',
      teacher: true,
    }),
  };

  const app = Fastify();
  register(app, {
    registration: { ready: vi.fn(), issue: vi.fn(), verify: vi.fn(), confirmCode: vi.fn() },
    sessions: {
      ready: vi.fn(),
      create: vi.fn(),
      refresh: vi.fn(),
      logout: vi.fn(),
      authenticate: vi.fn(),
      authenticateWaiting: vi.fn(),
    },
    session: vi.fn(),
    delivery: { send: vi.fn() },
    webOrigin: 'https://web.example',
    ...(options.includeAdmin === false ? {} : { admin: admin as unknown as AdminService }),
    ...(options.includeTeachers === false ? {} : { teachers: teachers as unknown as TeacherService }),
  });

  const headers = { authorization: 'Bearer admin-token' };
  return { app, admin, teachers, headers };
}

describe('admin teacher HTTP routes', () => {
  it('requires a bearer token and sets no-store', async () => {
    const { app, admin, teachers } = setup();

    try {
      const listed = await app.inject({ method: 'GET', url: '/v1/admin/teachers' });
      expect(listed.statusCode).toBe(401);
      expect(listed.headers['cache-control']).toBe('no-store');

      const updated = await app.inject({
        method: 'PUT',
        url: '/v1/admin/teachers',
        payload: { email: 'ana@example.test', teacher: true },
      });
      expect(updated.statusCode).toBe(401);
      expect(updated.headers['cache-control']).toBe('no-store');

      expect(admin.authorize).not.toHaveBeenCalled();
      expect(teachers.list).not.toHaveBeenCalled();
      expect(teachers.set).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('rejects denied admins with 403 before calling teacher service', async () => {
    const { app, admin, teachers, headers } = setup();
    admin.authorize.mockRejectedValue(new IdentityError(403, 'ADMIN_SCOPE_DENIED', 'Scope denied'));

    try {
      const response = await app.inject({
        method: 'PUT',
        url: '/v1/admin/teachers',
        headers,
        payload: { email: 'ana@example.test', teacher: true },
      });

      expect(response.statusCode).toBe(403);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(admin.authorize).toHaveBeenCalledWith('admin-token', { type: 'global' });
      expect(teachers.set).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('rejects unknown body properties and non-boolean teacher values', async () => {
    const { app, teachers, headers } = setup();

    try {
      const extra = await app.inject({
        method: 'PUT',
        url: '/v1/admin/teachers',
        headers,
        payload: { email: 'ana@example.test', teacher: true, extra: 'nope' },
      });
      expect(extra.statusCode).toBe(400);

      const coerced = await app.inject({
        method: 'PUT',
        url: '/v1/admin/teachers',
        headers,
        payload: { email: 'ana@example.test', teacher: 'true' },
      });
      expect(coerced.statusCode).toBe(400);

      expect(teachers.set).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('passes admin id, email, boolean and request id on success and lists teachers', async () => {
    const { app, admin, teachers, headers } = setup();

    try {
      const listed = await app.inject({
        method: 'GET',
        url: '/v1/admin/teachers',
        headers,
      });
      expect(listed.statusCode).toBe(200);
      expect(listed.headers['cache-control']).toBe('no-store');
      expect(listed.json()).toEqual({
        items: [{ id: 'teacher-1', email: 'ana@example.test', displayName: 'Ana' }],
      });
      expect(admin.authorize).toHaveBeenCalledWith('admin-token', { type: 'global' });

      const updated = await app.inject({
        method: 'PUT',
        url: '/v1/admin/teachers',
        headers,
        payload: { email: 'ana@example.test', teacher: true },
      });
      expect(updated.statusCode).toBe(200);
      expect(updated.headers['cache-control']).toBe('no-store');
      expect(teachers.set).toHaveBeenCalledWith('admin-1', 'ana@example.test', true, expect.any(String));
    } finally {
      await app.close();
    }
  });

  it('returns 503 when admin or teachers dependency is missing', async () => {
    const noTeachers = setup({ includeTeachers: false });
    const noAdmin = setup({ includeAdmin: false });

    try {
      const first = await noTeachers.app.inject({
        method: 'GET',
        url: '/v1/admin/teachers',
        headers: noTeachers.headers,
      });
      expect(first.statusCode).toBe(503);
      expect(first.headers['cache-control']).toBe('no-store');

      const second = await noAdmin.app.inject({
        method: 'PUT',
        url: '/v1/admin/teachers',
        headers: noAdmin.headers,
        payload: { email: 'ana@example.test', teacher: true },
      });
      expect(second.statusCode).toBe(503);
      expect(second.headers['cache-control']).toBe('no-store');
    } finally {
      await Promise.all([noTeachers.app.close(), noAdmin.app.close()]);
    }
  });
});
