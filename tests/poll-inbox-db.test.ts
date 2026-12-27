import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { receivePollClosed } from '../services/notifications/src/poll-inbox';
import { getPool, closePool } from '../services/notifications/src/db';
import { listNotifications } from '../services/notifications/src/repositories/notification.repository';

describe.skipIf(!process.env.CU059_TEST_URL)('Poll closure inbox PostgreSQL', () => {
  const schema = 'poll_inbox_' + randomUUID().replaceAll('-', '');
  const original = process.env.DATABASE_URL;
  const closer = randomUUID();
  const first = randomUUID();
  const second = randomUUID();
  function envelope(closedBy: string | null = closer) {
    const pollId = randomUUID();
    return {
      id: randomUUID(), source: 'events', type: 'poll.closed', version: 1,
      subject: pollId, occurredAt: new Date().toISOString(), requestId: randomUUID(),
      data: { groupId: randomUUID(), pollId, closedAt: new Date().toISOString(),
        result: 'no_votes', winnerOptionId: null, closedBy },
    };
  }
  beforeAll(async () => {
    const url = new URL(process.env.CU059_TEST_URL!);
    url.searchParams.set('options', '-c search_path=' + schema);
    process.env.DATABASE_URL = url.href;
    await getPool().query('CREATE SCHEMA ' + schema);
    for (const file of ['001_notification_foundation', '002_delivery', '003_announcements', '004_announcement_quarantine', '005_poll_inbox']) {
      await getPool().query(readFileSync('services/notifications/migrations/' + file + '.sql', 'utf8'));
    }
  });
  afterAll(async () => {
    try { await getPool().query('DROP SCHEMA ' + schema + ' CASCADE'); }
    finally {
      await closePool();
      if (original === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = original;
    }
  });
  it('fans out once, omits the manual closer and returns the exact poll target', async () => {
    const event = envelope();
    expect(await receivePollClosed(event, async () => [closer, first, second, first])).toBe(2);
    const rows = await getPool().query('SELECT user_id FROM notifications WHERE poll_id=$1', [event.data.pollId]);
    expect(rows.rows.map(row => row.user_id).sort()).toEqual([first, second].sort());
    const page = await listNotifications(first);
    expect(page.items.find(item => item.groupId === event.data.groupId)).toMatchObject({ pollId: event.data.pollId });
    const absent = vi.fn(async () => { throw Error('Group no longer exists'); });
    expect(await receivePollClosed(event, absent)).toBe(0);
    expect(await receivePollClosed({ ...event, id: randomUUID() }, absent)).toBe(0);
    expect(absent).not.toHaveBeenCalled();
  });
  it('atomically deduplicates concurrent consumers and includes all automatic recipients', async () => {
    const event = envelope(null);
    const counts = await Promise.all(Array.from({ length: 8 }, () => receivePollClosed(
      { ...event, id: randomUUID() }, async () => [closer, first, second],
    )));
    expect(counts.reduce<number>((sum, count) => sum + (count ?? 0), 0)).toBe(3);
    expect((await getPool().query('SELECT 1 FROM notifications WHERE poll_id=$1', [event.data.pollId])).rowCount).toBe(3);
  });
  it('skips members who muted this circle and never backfills them on redelivery', async () => {
    const event = envelope(null);
    const muted = randomUUID();
    const mutedElsewhere = randomUUID();
    const noPreferences = randomUUID();
    const audience = async () => [muted, mutedElsewhere, noPreferences];

    await getPool().query(
      `INSERT INTO notification_preferences(user_id,muted_group_ids)
       VALUES ($1,ARRAY[$2::uuid]),($3,ARRAY[$4::uuid])`,
      [muted, event.data.groupId, mutedElsewhere, randomUUID()],
    );

    expect(await receivePollClosed(event, audience)).toBe(2);

    // Unmuting later must not turn a redelivery into a late notice.
    await getPool().query('DELETE FROM notification_preferences WHERE user_id=$1', [muted]);
    expect(await receivePollClosed(event, audience)).toBe(0);
    expect(await receivePollClosed({ ...event, id: randomUUID() }, audience)).toBe(0);

    const rows = await getPool().query(
      'SELECT user_id FROM notifications WHERE poll_id=$1',
      [event.data.pollId],
    );
    expect(rows.rows.map(row => row.user_id).sort()).toEqual([mutedElsewhere, noPreferences].sort());
  });
  it('records the closure even when every recipient muted the circle', async () => {
    const event = envelope(null);
    const muted = randomUUID();

    await getPool().query(
      'INSERT INTO notification_preferences(user_id,muted_group_ids) VALUES ($1,ARRAY[$2::uuid])',
      [muted, event.data.groupId],
    );

    expect(await receivePollClosed(event, async () => [muted])).toBe(0);

    const receipts = await getPool().query(
      'SELECT 1 FROM poll_closure_receipts WHERE envelope_id=$1',
      [event.id],
    );
    expect(receipts.rowCount).toBe(1);
  });
  it('retries membership outages without persisting a receipt', async () => {
    const event = envelope();
    await expect(receivePollClosed(event, async () => { throw Error('Dependency unavailable'); })).rejects.toThrow();
    expect((await getPool().query('SELECT 1 FROM poll_closure_receipts WHERE poll_id=$1', [event.data.pollId])).rowCount).toBe(0);
    expect(await receivePollClosed(event, async () => [first])).toBe(1);
  });
  it('rolls back the receipt and all inbox rows when insertion fails', async () => {
    const event = envelope();
    await getPool().query(`CREATE FUNCTION reject_poll_row() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'Synthetic insertion failure'; END $$`);
    await getPool().query('CREATE TRIGGER reject_poll BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION reject_poll_row()');
    try {
      await expect(receivePollClosed(event, async () => [first, second])).rejects.toThrow();
      expect((await getPool().query('SELECT 1 FROM poll_closure_receipts WHERE poll_id=$1', [event.data.pollId])).rowCount).toBe(0);
      expect((await getPool().query('SELECT 1 FROM notifications WHERE poll_id=$1', [event.data.pollId])).rowCount).toBe(0);
    } finally {
      await getPool().query('DROP TRIGGER reject_poll ON notifications');
      await getPool().query('DROP FUNCTION reject_poll_row()');
    }
    expect(await receivePollClosed(event, async () => [first, second])).toBe(2);
  });
  it('rejects malformed or unrelated envelopes before asking for recipients', async () => {
    const members = vi.fn(async () => [first]);
    const event = envelope();
    for (const value of [{ ...event, source: 'groups' }, { ...event, subject: randomUUID() },
      { ...event, data: { ...event.data, closedBy: 'invalid' } }]) {
      await expect(receivePollClosed(value, members)).rejects.toThrow();
    }
    expect(members).not.toHaveBeenCalled();
  });
});
