import { describe, expect, it, vi } from 'vitest';
import {
  collectMyData,
  exportFileName,
  type ExportOrigins,
} from '../packages/member-ui/export.js';

const origins: ExportOrigins = {
  identity: 'https://identity.example',
  groups: 'https://groups.example',
  location: 'https://location.example',
  media: 'https://media.example',
  notifications: 'https://notifications.example',
  expenses: 'https://expenses.example',
  calls: 'https://calls.example',
  events: 'https://events.example',
};

const expectedPaths: Record<string, string> = {
  'https://identity.example/v1/auth/export': 'account',
  'https://groups.example/v1/groups/export': 'circles',
  'https://location.example/v1/location/export': 'location',
  'https://media.example/v1/media/export': 'photos',
  'https://notifications.example/v1/notifications/export': 'notifications',
  'https://expenses.example/v1/expenses/export': 'expenses',
  'https://calls.example/v1/calls/export': 'calls',
  'https://events.example/v1/events/export': 'events',
};

describe('member data export client', () => {
  it('collects all eight parts in parallel with Bearer auth and no-store', async () => {
    const token = 'secret-access-token-value';
    const seenUrls: string[] = [];

    const send = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      seenUrls.push(url);
      expect(url).not.toContain(token);
      expect(init?.method).toBe('GET');
      expect(init?.credentials).toBe('omit');
      expect(init?.cache).toBe('no-store');
      expect(init?.headers).toMatchObject({ Authorization: `Bearer ${token}` });

      if (url.startsWith(origins.identity)) {
        expect(init?.headers).toMatchObject({ 'X-CircleUp-Client': 'mobile' });
      }

      return Response.json({ part: expectedPaths[url] });
    });

    const result = await collectMyData({
      origins,
      access: async () => token,
      fetch: send as unknown as typeof fetch,
    });

    expect(send).toHaveBeenCalledTimes(8);
    expect(new Set(seenUrls)).toEqual(new Set(Object.keys(expectedPaths)));
    expect(result.format).toBe(1);
    expect(Number.isFinite(Date.parse(result.exportedAt))).toBe(true);
    expect(result.account).toEqual({ part: 'account' });
    expect(result.circles).toEqual({ part: 'circles' });
    expect(result.location).toEqual({ part: 'location' });
    expect(result.photos).toEqual({ part: 'photos' });
    expect(result.notifications).toEqual({ part: 'notifications' });
    expect(result.expenses).toEqual({ part: 'expenses' });
    expect(result.calls).toEqual({ part: 'calls' });
    expect(result.events).toEqual({ part: 'events' });
  });

  it('rejects the whole export if any single service fails', async () => {
    const send = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/v1/calls/export')) {
        return new Response('unavailable', { status: 503 });
      }

      return Response.json({ ok: true });
    });

    await expect(
      collectMyData({
        origins,
        access: async () => 'member-token',
        fetch: send as unknown as typeof fetch,
      }),
    ).rejects.toThrow('Could not collect all your data. Please try again.');
  });

  it('builds the dated download filename', () => {
    expect(exportFileName(new Date('2026-12-25T18:30:00.000Z'))).toBe(
      'circleup-my-data-2026-12-25.json',
    );
  });
});
