import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import Redis from 'ioredis';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PhotoRemovalConsumer, receivePhotoRemoval, recordPreview } from '../services/admin/src/photos.js';
import { createReport, decideReport, listAudit, listReports } from '../services/admin/src/reports.js';

const url = process.env.ADMIN_TEST_URL;
const valkeyUrl = process.env.ADMIN_TEST_VALKEY_URL;

describe.skipIf(!url)('photo previews and removals on PostgreSQL', () => {
  const schema = 'photos_' + randomUUID().replaceAll('-', '');
  const admin = randomUUID();
  let db: pg.Pool;

  beforeAll(async () => {
    db = new pg.Pool({ connectionString: url, options: '-c search_path=' + schema });
    await db.query('CREATE SCHEMA ' + schema);
    for (const file of readdirSync('services/admin/migrations').sort()) {
      await db.query(readFileSync('services/admin/migrations/' + file, 'utf8'));
    }
  });

  afterAll(async () => {
    await db.query('DROP SCHEMA ' + schema + ' CASCADE');
    await db.end();
    vi.unstubAllEnvs();
  });

  /** Save one open report from a new person. */
  const report = (targetId: string, targetType = 'photo') =>
    createReport(db, randomUUID(), randomUUID(), { targetType, targetId, reason: 'Not mine' });

  /** Build the event that Media sends after a removal. */
  const removal = (photoId: string) => {
    const groupId = randomUUID();

    return {
      id: randomUUID(), type: 'photo.removed_by_admin', version: 1, source: 'media',
      occurredAt: '2026-12-27T10:00:00.000Z', subject: groupId, requestId: 'photo-test',
      data: { groupId, photoId, actorId: admin, reason: 'Shared without permission' },
    };
  };

  /** The audit entries about these ids, as an admin sees them. */
  const audit = async (...ids: string[]) =>
    (await listAudit(db, { limit: '100' })).items.filter(entry => ids.includes(entry.resourceId));

  const status = async (id: string) =>
    (await listReports(db, { limit: '100' })).items.find(item => item.id === id)?.status;

  it('allows and records a preview only while a photo report is open', async () => {
    const photo = randomUUID();
    expect(await recordPreview(db, admin, photo)).toBe(false);

    // The same id reported as something else is not a photo report.
    await report(photo, 'user');
    expect(await recordPreview(db, admin, photo)).toBe(false);
    expect(await audit(photo)).toEqual([]);

    const { id } = await report(photo);
    expect(await recordPreview(db, admin, photo)).toBe(true);
    expect(await recordPreview(db, admin, photo)).toBe(true);
    expect(await audit(photo)).toEqual(Array(2).fill({
      id: expect.any(String), actorId: admin, action: 'photo.previewed',
      resourceId: photo, occurredAt: expect.any(String),
    }));

    await decideReport(db, admin, id, randomUUID(), { decision: 'dismissed', reason: 'Fine' });
    expect(await recordPreview(db, admin, photo)).toBe(false);
    expect(await audit(photo)).toHaveLength(2);
  });

  it('saves a removal once and closes every open report about the photo', async () => {
    const photo = randomUUID();
    const [first, second, other] = [await report(photo), await report(photo), await report(randomUUID())];
    const event = removal(photo);

    // The same event twice at once, then again later.
    const results = await Promise.all([receivePhotoRemoval(db, event), receivePhotoRemoval(db, event)]);
    expect(results.sort()).toEqual([false, true]);
    expect(await receivePhotoRemoval(db, event)).toBe(false);

    expect(await audit(photo)).toEqual([{
      id: event.id, actorId: admin, action: 'photo.removed', resourceId: photo,
      occurredAt: event.occurredAt, reason: 'Shared without permission',
    }]);

    const closed = await audit(first.id, second.id);
    expect(closed).toHaveLength(2);
    for (const entry of closed) {
      expect(entry).toMatchObject({
        actorId: admin, action: 'report.resolved',
        reason: 'Closed automatically: an admin removed the reported photo.',
      });
    }
    expect(await status(first.id)).toBe('resolved');
    expect(await status(other.id)).toBe('open');

    // Closing it by hand afterwards is refused, not saved twice.
    await expect(decideReport(db, admin, first.id, randomUUID(), { decision: 'dismissed', reason: 'Late' }))
      .rejects.toMatchObject({ code: 'ALREADY_DECIDED' });
  });

  it('leaves a report that an admin already closed as it was', async () => {
    const photo = randomUUID();
    const { id } = await report(photo);
    await decideReport(db, admin, id, randomUUID(), { decision: 'dismissed', reason: 'Closed by hand' });

    expect(await receivePhotoRemoval(db, removal(photo))).toBe(true);
    expect(await status(id)).toBe('dismissed');
    expect(await audit(id)).toEqual([expect.objectContaining({ action: 'report.dismissed', reason: 'Closed by hand' })]);
  });

  it('gives a report exactly one decision when both happen together', async () => {
    for (let round = 0; round < 10; round++) {
      const photo = randomUUID();
      const { id } = await report(photo);
      const [, received] = await Promise.allSettled([
        decideReport(db, admin, id, randomUUID(), { decision: 'dismissed', reason: 'By hand' }),
        receivePhotoRemoval(db, removal(photo)),
      ]);

      expect(received).toMatchObject({ status: 'fulfilled', value: true });
      const [decision, ...more] = await audit(id);
      expect(more).toEqual([]);
      expect(decision.action).toBe('report.' + (await status(id)));
    }
  });

  it('ignores other events and refuses a forged one', async () => {
    const event = removal(randomUUID());
    expect(await receivePhotoRemoval(db, { ...event, type: 'photo.deleted' })).toBe(false);
    await expect(receivePhotoRemoval(db, { ...event, source: 'groups' })).rejects.toThrow('INVALID_EVENT');
    await expect(receivePhotoRemoval(db, { ...event, subject: randomUUID() })).rejects.toThrow('INVALID_EVENT');
    await expect(receivePhotoRemoval(db, { ...event, data: { ...event.data, reason: '' } })).rejects.toThrow('INVALID_EVENT');
  });

  it.skipIf(!valkeyUrl)('keeps an event while the database is down and saves it once after redelivery', async () => {
    vi.stubEnv('EVENTS_LOCAL_FIXTURE', '1');
    const stream = 'photo-report-' + randomUUID();
    const queue = new Redis(valkeyUrl!);
    const photo = randomUUID();
    const { id } = await report(photo);
    const event = JSON.stringify(removal(photo));
    const down = { connect: async () => { throw new Error('down'); } } as unknown as pg.Pool;
    const first = new PhotoRemovalConsumer(valkeyUrl!, down, stream, 0);
    const second = new PhotoRemovalConsumer(valkeyUrl!, db, stream, 0);

    try {
      await queue.xadd(stream, '*', 'event', event);
      await expect(first.tick()).rejects.toThrow('pending');
      expect(await status(id)).toBe('open');

      // Media may also send the same event a second time.
      await queue.xadd(stream, '*', 'event', event);
      expect(await second.tick()).toBe(1);
      expect(await second.tick()).toBe(0);
      expect(await status(id)).toBe('resolved');
      expect(await audit(photo)).toHaveLength(1);
      expect((await queue.xpending(stream, 'admin-photo-removals-v1'))[0]).toBe(0);
    } finally {
      first.close();
      second.close();
      await queue.del(stream);
      queue.disconnect();
    }
  });
});
