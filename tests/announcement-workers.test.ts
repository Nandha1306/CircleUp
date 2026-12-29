import { spawnSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';

const host = vi.hoisted(() => ({
  runWorker: vi.fn(),
  query: vi.fn(),
  ready: vi.fn(),
  closePool: vi.fn(),
  closeMembers: vi.fn(),
  closeStream: vi.fn(),
  currentMembers: vi.fn(),
  tick: vi.fn(),
  construct: vi.fn(),
  publish: vi.fn(),
  schedule: vi.fn(),
  deliverable: vi.fn(),
  bodies: [] as string[],
}));

vi.mock('../packages/events/stream.js', () => ({
  EventStream: class {
    ready = vi.fn();
    close = vi.fn();
    publish = host.publish;
  },
}));
vi.mock('../services/events/src/outbox.js', () => ({
  EventAnnouncementOutbox: class {
    ready = vi.fn();
    scheduleReminders = host.schedule;
    canDeliverReminder = host.deliverable;
    async tick(publish: (body: string) => Promise<unknown>) {
      for (const body of host.bodies) await publish(body);
      return host.bodies.length;
    }
  },
}));

vi.mock('../packages/events/worker.js', () => ({ runWorker: host.runWorker }));
vi.mock('../services/notifications/src/db.js', () => ({
  getPool: () => ({ query: host.query }),
  closePool: host.closePool,
}));
vi.mock('../services/notifications/src/eligible-members-grpc.js', () => ({
  EligibleMembersGrpc: class {
    ready = host.ready;
    currentMembers = host.currentMembers;
    close = host.closeMembers;
  },
}));
vi.mock('../services/notifications/src/announcements.js', () => ({
  AnnouncementConsumer: class {
    constructor(...args: unknown[]) { host.construct(...args); }
    tick = host.tick;
    close = host.closeStream;
  },
}));

describe('announcement worker entry points', () => {
  it.each([
    ['notifications/src/announcement-worker', 'Announcement consumer startup failed'],
    ['events/src/announcement-publisher', 'Announcement publisher startup failed'],
  ])('fails closed without configuration in %s', (path, message) => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'services/' + path + '.ts'], {
      env: { ...process.env, DATABASE_URL: '', EVENTS_DATABASE_URL: '', EVENTS_VALKEY_URL: '' },
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe(message);
  }, 15000);

  it('schedules reminders and publishes only those that still apply', async () => {
    vi.stubEnv('EVENTS_DATABASE_URL', 'postgres://localhost/test');
    vi.stubEnv('EVENTS_VALKEY_URL', 'rediss://valkey.test');
    const reminder = (eventId: string) => JSON.stringify({ type: 'event.reminder_due', data: { eventId } });
    const cancelled = JSON.stringify({ type: 'event.cancelled', data: { eventId: 'moved' } });
    host.bodies = [reminder('current'), reminder('moved'), cancelled];
    host.deliverable.mockImplementation(async data => data.eventId === 'current');

    try {
      await import('../services/events/src/announcement-publisher.js');
      const [, tick, close] = host.runWorker.mock.calls[0];
      // A dropped reminder counts as handled, so it is not retried.
      expect(await tick()).toBe(3);
      expect(host.schedule).toHaveBeenCalledOnce();
      expect(host.publish.mock.calls).toEqual([[reminder('current')], [cancelled]]);
      await close();
    } finally {
      vi.unstubAllEnvs();
      host.runWorker.mockClear();
    }
  });

  it('checks dependencies, forwards the actor and closes all resources', async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://localhost/test');
    vi.stubEnv('EVENTS_VALKEY_URL', 'rediss://valkey.test');
    vi.stubEnv('GROUPS_MEMBERSHIP_ADDRESS', 'groups.test:1234');
    vi.stubEnv('GROUPS_MEMBERSHIP_TLS_DIR', 'test-tls');
    try {
      await import('../services/notifications/src/announcement-worker.js');
      expect(host.runWorker).toHaveBeenCalledOnce();
      const [initialize, tick, close] = host.runWorker.mock.calls[0];
      await initialize();
      expect(host.query).toHaveBeenCalledOnce();
      expect(host.ready).toHaveBeenCalledOnce();
      const [url, members, validateReminder] = host.construct.mock.calls[0];
      expect(url).toBe('rediss://valkey.test');
      await members('group', 'actor');
      expect(host.currentMembers).toHaveBeenCalledWith('group', 'actor');
      expect(await validateReminder({}, Date.now() - 60_000)).toBe(true);
      expect(await validateReminder({}, Date.now() - 11 * 60_000)).toBe(false);
      host.tick.mockResolvedValue(2);
      expect(await tick()).toBe(2);
      await close();
      expect(host.closeStream).toHaveBeenCalledOnce();
      expect(host.closeMembers).toHaveBeenCalledOnce();
      expect(host.closePool).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
