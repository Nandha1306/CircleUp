import { describe, expect, it, vi } from 'vitest';
import {
  ClassesApiError,
  createClassesApi,
  studentStatusText,
} from '../packages/groups-ui/classes-api.js';
import type { MemberSessionAccess } from '../packages/member-ui/session.js';

const session: MemberSessionAccess = {
  identity: { userId: 'teacher', sessionId: 'session-1', email: 'teacher@example.org', expiresAt: 9999999999999 },
  access: async () => 'member-token',
};

describe('classes API client', () => {
  it('does not create a roster if the login changes while obtaining a token', async () => {
    let release!: (token: string) => void;
    const access = new Promise<string>(resolve => { release = resolve; });
    const changing = { ...session, identity: { ...session.identity! }, access: () => access };
    const send = vi.fn();
    const api = createClassesApi({ origin: '', session: changing, fetch: send });
    const result = api.createRoster('Class 8B', 'ana@example.org');
    changing.identity = { ...changing.identity, sessionId: 'session-2' };
    release('new-token');
    await expect(result).rejects.toMatchObject({ status: 401 });
    expect(send).not.toHaveBeenCalled();
  });

  it('does not expose invitations returned after the account changes', async () => {
    const changing = { ...session, identity: { ...session.identity! } };
    const send = vi.fn(async () => {
      changing.identity = { ...changing.identity, userId: 'other' };
      return Response.json({ group: { id: 'class', name: 'Class' }, invitations: [] });
    });
    const api = createClassesApi({ origin: '', session: changing, fetch: send });
    await expect(api.createRoster('Class', 'ana@example.org')).rejects.toMatchObject({ status: 401 });
  });
  it('creates a roster using the existing authenticated endpoint and preserves invitation results', async () => {
    const created = { group: { id: 'class-id', name: 'Class 8B' }, invitations: [
      { email: 'ana@example.org', link: '/join/private', emailStatus: 'off' },
    ] };
    const send = vi.fn().mockResolvedValue(Response.json(created, { status: 201 }));
    const api = createClassesApi({ origin: 'https://groups.example', session, fetch: send });
    await expect(api.createRoster('Class 8B', 'ana@example.org')).resolves.toEqual(created);
    expect(send).toHaveBeenCalledWith('https://groups.example/v1/groups/roster', expect.objectContaining({
      method: 'POST', headers: expect.objectContaining({ Authorization: 'Bearer member-token' }),
      body: JSON.stringify({ name: 'Class 8B', roster: 'ana@example.org' }),
    }));
  });

  it('reports a refused roster creation without returning an invitation', async () => {
    const send = vi.fn().mockResolvedValue(new Response('{}', { status: 403 }));
    const api = createClassesApi({ origin: '', session, fetch: send });
    await expect(api.createRoster('Class 8B', 'ana@example.org')).rejects.toMatchObject({ status: 403 });
  });
  it('loads classes with bearer auth and no caching', async () => {
    const payload = {
      items: [
        {
          id: '00000000-0000-4000-8000-000000000003',
          name: 'Class A',
          status: 'active',
          memberCount: 2,
          students: [
            { email: 'ana@example.org', displayName: 'Ana', status: 'joined' },
            { email: 'bob@example.org', status: 'invited' },
          ],
        },
      ],
    };

    const send = vi.fn().mockResolvedValue(Response.json(payload));
    const api = createClassesApi({ origin: 'https://api.example', session, fetch: send });

    expect(await api.list()).toEqual(payload.items);
    expect(send.mock.calls[0][0]).toBe('https://api.example/v1/groups/classes');
    expect(send.mock.calls[0][1]).toMatchObject({
      method: 'GET',
      credentials: 'omit',
      cache: 'no-store',
      headers: { Authorization: 'Bearer member-token' },
    });
  });

  it('sends an email invitation request body when re-inviting a student', async () => {
    const created = {
      id: '00000000-0000-4000-8000-000000000009',
      expiresAt: '2026-12-26T12:00:00.000Z',
      status: 'created',
      link: '/join#abc123',
    };

    const send = vi.fn().mockResolvedValue(Response.json(created, { status: 201 }));
    const api = createClassesApi({ origin: 'https://api.example', session, fetch: send });

    expect(await api.reinvite('class-1', 'bob@example.org')).toEqual(created);
    expect(send.mock.calls[0][0]).toBe('https://api.example/v1/groups/class-1/invites');
    expect(send.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      credentials: 'omit',
      cache: 'no-store',
      headers: {
        Authorization: 'Bearer member-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ channel: 'email', email: 'bob@example.org' }),
    });
  });

  it('reports 403 as a teacher-access ClassesApiError', async () => {
    const send = vi.fn().mockResolvedValue(new Response(null, { status: 403 }));
    const api = createClassesApi({ origin: 'https://api.example', session, fetch: send });

    await expect(api.list()).rejects.toMatchObject({
      name: 'Error',
      status: 403,
      message: 'Only teachers have classes. Ask an administrator to mark your account as a teacher.',
    });

    await expect(api.list()).rejects.toBeInstanceOf(ClassesApiError);
  });

  it('formats readable student statuses', () => {
    expect(studentStatusText('joined')).toBe('Joined');
    expect(studentStatusText('invited')).toBe('Invited');
    expect(studentStatusText('waiting_for_parent')).toBe('Waiting for a parent');
    expect(studentStatusText('expired')).toBe('Invitation expired');
    expect(studentStatusText('declined')).toBe('Declined');
    expect(studentStatusText('left')).toBe('Left');
  });
});
