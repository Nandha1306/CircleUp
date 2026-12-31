import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ActivityConsumer, receiveActivity, type ActivitySource } from '../services/notifications/src/activity';
import { closePool, getPool } from '../services/notifications/src/db';

const valkeyUrl = process.env.ACTIVITY_TEST_VALKEY_URL;

describe.skipIf(!process.env.CU059_TEST_URL)('Activity notices PostgreSQL', () => {
  const schema = 'activity_' + randomUUID().replaceAll('-', '');
  const original = process.env.DATABASE_URL;
  const actor = randomUUID();
  const first = randomUUID();
  const second = randomUUID();
  const everyone = async () => [actor, first, second];

  /** Build one valid event; extra data fields override the defaults. */
  function envelope(type: string, data: Record<string, unknown> = {}) {
    const groupId = randomUUID();
    const media = type.startsWith('photo.');
    const id = media ? { photoId: randomUUID() }
      : type === 'expense.created' ? { expenseId: randomUUID() } : { settlementId: randomUUID() };
    return {
      id: randomUUID(), type, version: 1, source: media ? 'media' : 'expenses',
      occurredAt: new Date().toISOString(), subject: groupId, requestId: randomUUID(),
      data: { groupId, ...id, actorId: actor, ...data } as Record<string, unknown> & { groupId: string },
    };
  }

  /** Who got a notice for this circle. */
  async function recipients(groupId: string): Promise<string[]> {
    const { rows } = await getPool().query('SELECT user_id FROM notifications WHERE group_id=$1', [groupId]);
    return rows.map(row => row.user_id).sort();
  }

  beforeAll(async () => {
    const url = new URL(process.env.CU059_TEST_URL!);
    url.searchParams.set('options', '-c search_path=' + schema);
    process.env.DATABASE_URL = url.href;
    await getPool().query('CREATE SCHEMA ' + schema);
    for (const file of readdirSync('services/notifications/migrations').sort()) {
      await getPool().query(readFileSync('services/notifications/migrations/' + file, 'utf8'));
    }
  });

  afterAll(async () => {
    try {
      await getPool().query('DROP SCHEMA ' + schema + ' CASCADE');
    } finally {
      await closePool();
      if (original === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = original;
    }
  });

  it('tells the others once about an expense, even when the event arrives twice', async () => {
    const event = envelope('expense.created');
    expect(await receiveActivity(event, 'expenses', everyone)).toBe(2);
    expect(await receiveActivity(event, 'expenses', everyone)).toBe(0);
    expect(await recipients(event.data.groupId)).toEqual([first, second].sort());
    const { rows } = await getPool().query(
      'SELECT DISTINCT kind, title FROM notifications WHERE group_id=$1', [event.data.groupId]);
    expect(rows).toEqual([{ kind: 'expense.created', title: 'New expense in your circle' }]);
  });

  it('asks Groups on behalf of the actor, so blockers and former members get nothing', async () => {
    const event = envelope('expense.created');
    // Groups has already removed `second`, who blocked the actor or left the circle.
    const members = vi.fn(async () => [actor, first]);
    await receiveActivity(event, 'expenses', members);
    expect(members).toHaveBeenCalledWith(event.data.groupId, actor);
    expect(await recipients(event.data.groupId)).toEqual([first]);
  });

  it('keeps one unread chat notice, and renews it after the member has read the chat', async () => {
    const groupId = randomUUID();
    const message = (data: Record<string, unknown> = {}) => ({
      ...envelope('expense.created'), type: 'chat.message', source: 'groups', subject: groupId,
      data: { groupId, actorId: actor, activeReaderIds: [] as string[], caughtUpIds: [] as string[], ...data },
    });
    const unread = async (userId: string) => (await getPool().query(
      'SELECT id FROM notifications WHERE group_id=$1 AND user_id=$2 AND NOT is_read', [groupId, userId],
    )).rows.map(row => row.id);

    await receiveActivity(message({ activeReaderIds: [second], caughtUpIds: [second] }), 'groups', everyone);
    expect(await recipients(groupId)).toEqual([first]);
    const [earlier] = await unread(first);

    await receiveActivity(message(), 'groups', everyone);
    expect(await unread(first)).toEqual([earlier]);

    const next = message({ caughtUpIds: [first] });
    await receiveActivity(next, 'groups', everyone);
    await receiveActivity(next, 'groups', everyone);
    expect(await unread(first)).toHaveLength(1);
    expect(await unread(first)).not.toEqual([earlier]);
  });

  it('skips a member who muted the circle', async () => {
    const event = envelope('expense.created');
    await getPool().query(
      'INSERT INTO notification_preferences(user_id,muted_group_ids) VALUES($1,$2)',
      [second, [event.data.groupId]]);
    await receiveActivity(event, 'expenses', everyone);
    expect(await recipients(event.data.groupId)).toEqual([first]);
  });

  it('tells only the payer about a confirmed payment', async () => {
    const event = envelope('settlement.confirmed', { payerId: first });
    expect(await receiveActivity(event, 'expenses', everyone)).toBe(1);
    expect(await recipients(event.data.groupId)).toEqual([first]);

    const left = envelope('settlement.confirmed', { payerId: first });
    expect(await receiveActivity(left, 'expenses', async () => [actor, second])).toBe(0);
  });

  it('announces a joined member to current peers and sends removal only to that person', async () => {
    const groupId = randomUUID();
    const event = {
      id: randomUUID(), type: 'membership.changed', version: 1, source: 'groups',
      occurredAt: new Date().toISOString(), subject: groupId, requestId: randomUUID(),
      data: { groupId, userId: actor, action: 'joined', revision: 1 },
    };
    const members = vi.fn(async () => [actor, first, second]);
    expect(await receiveActivity(event, 'groups', members)).toBe(2);
    expect(members).toHaveBeenCalledWith(event.data.groupId, actor);
    expect(await recipients(event.data.groupId)).toEqual([first, second].sort());

    const removedGroupId = randomUUID();
    const removed = {
      ...event,
      id: randomUUID(),
      subject: removedGroupId,
      data: { ...event.data, groupId: removedGroupId, action: 'removed' },
    };
    members.mockClear();
    expect(await receiveActivity(removed, 'groups', members)).toBe(1);
    expect(members).not.toHaveBeenCalled();
    expect(await recipients(removed.data.groupId)).toEqual([actor]);
    const { rows } = await getPool().query(
      'SELECT kind,title FROM notifications WHERE group_id=$1', [removed.data.groupId]);
    expect(rows).toEqual([{ kind: 'membership.changed', title: 'You were removed from your circle' }]);
  });

  it('notifies only a still-valid owner about a join request', async () => {
    const groupId = randomUUID();
    const event = {
      id: randomUUID(), type: 'join.requested', version: 1, source: 'groups',
      occurredAt: new Date().toISOString(), subject: groupId, requestId: randomUUID(),
      data: { groupId, userId: actor, ownerId: first, joinRequestId: randomUUID() },
    };
    const isOwner = vi.fn(async () => true);
    expect(await receiveActivity(event, 'groups', everyone, { isOwner })).toBe(1);
    expect(isOwner).toHaveBeenCalledWith(event.data.groupId, first);
    expect(await recipients(event.data.groupId)).toEqual([first]);

    const deniedGroupId = randomUUID();
    const denied = { ...event, id: randomUUID(), subject: deniedGroupId, data: { ...event.data, groupId: deniedGroupId } };
    isOwner.mockResolvedValue(false);
    expect(await receiveActivity(denied, 'groups', everyone, { isOwner })).toBe(0);
    expect(await recipients(denied.data.groupId)).toEqual([]);
  });

  it('notifies linked parents only and omits invites without a matching account', async () => {
    const parentGroupId = randomUUID();
    const parentEvent = {
      id: randomUUID(), type: 'parent.requested', version: 1, source: 'groups',
      occurredAt: new Date().toISOString(), subject: parentGroupId, requestId: randomUUID(),
      data: { groupId: parentGroupId, userId: actor, approvalId: randomUUID() },
    };
    const parents = vi.fn(async () => [first]);
    expect(await receiveActivity(parentEvent, 'groups', everyone, { parents })).toBe(1);
    expect(await recipients(parentEvent.data.groupId)).toEqual([first]);

    const inviteGroupId = randomUUID();
    const invite = {
      id: randomUUID(), type: 'invite.created', version: 1, source: 'groups',
      occurredAt: new Date().toISOString(), subject: inviteGroupId, requestId: randomUUID(),
      data: { groupId: inviteGroupId, inviteId: randomUUID(), channel: 'email' },
    };
    const inviteRecipient = vi.fn(async (): Promise<string | undefined> => second);
    expect(await receiveActivity(invite, 'groups', everyone, { inviteRecipient })).toBe(1);
    expect(await recipients(invite.data.groupId)).toEqual([second]);

    const unknownGroupId = randomUUID();
    const unknownAccount = { ...invite, id: randomUUID(), subject: unknownGroupId, data: { ...invite.data, groupId: unknownGroupId } };
    inviteRecipient.mockResolvedValue(undefined);
    expect(await receiveActivity(unknownAccount, 'groups', everyone, { inviteRecipient })).toBe(0);
    expect(await recipients(unknownAccount.data.groupId)).toEqual([]);
  });

  it('keeps one unread photo notice for three uploads, and adds one after it is read', async () => {
    const event = envelope('photo.ready');
    const groupId = event.data.groupId;
    const upload = () => receiveActivity(
      { ...event, id: randomUUID(), data: { ...event.data, photoId: randomUUID() } }, 'media', everyone);
    for (let photo = 0; photo < 3; photo++) await upload();
    expect(await recipients(groupId)).toEqual([first, second].sort());

    await getPool().query('UPDATE notifications SET is_read=true WHERE group_id=$1', [groupId]);
    expect(await upload()).toBe(2);
  });

  it('ignores old events and other types without asking Groups', async () => {
    const members = vi.fn(everyone);
    const old = envelope('expense.created', { actorId: undefined });
    const oldPayment = envelope('settlement.confirmed');
    const rejected = envelope('photo.rejected', { actorId: undefined });
    delete old.data.actorId;
    delete rejected.data.actorId;
    expect(await receiveActivity(old, 'expenses', members)).toBe(0);
    expect(await receiveActivity(oldPayment, 'expenses', members)).toBe(0);
    expect(await receiveActivity(rejected, 'media', members)).toBe(0);
    expect(members).not.toHaveBeenCalled();
  });

  it('refuses the wrong producer and events that break the contract', async () => {
    const members = vi.fn(everyone);
    const event = envelope('expense.created');
    for (const [value, source] of [
      [event, 'media'],
      [{ ...event, source: 'media' }, 'media'],
      [{ ...event, subject: randomUUID() }, 'expenses'],
      [{ ...event, data: { ...event.data, actorId: 'someone' } }, 'expenses'],
      [{ ...event, data: { ...event.data, amountMinor: '100' } }, 'expenses'],
    ] as [unknown, ActivitySource][]) {
      await expect(receiveActivity(value, source, members)).rejects.toThrow();
    }
    expect(members).not.toHaveBeenCalled();
  });

  it.skipIf(!valkeyUrl)('retries after Groups is down and acknowledges old events', async () => {
    vi.stubEnv('EVENTS_LOCAL_FIXTURE', '1');
    const raw = new Redis(valkeyUrl!);
    const event = envelope('expense.created');
    const old = envelope('expense.created');
    delete old.data.actorId;
    let down = true;
    const consumer = new ActivityConsumer(valkeyUrl!, 'expenses', async () => {
      if (down) throw Error('Groups unavailable');
      return [actor, first];
    }, {}, 0);
    const pending = async () =>
      (await raw.xpending('expenses.events', 'notifications-activity-v1') as [number])[0];
    try {
      await raw.del('expenses.events');
      for (const value of [old, event]) {
        await raw.xadd('expenses.events', '*', 'event', JSON.stringify(value));
      }
      await expect(consumer.tick()).rejects.toThrow('pending retry');
      expect(await pending()).toBe(1);

      down = false;
      expect(await consumer.tick()).toBe(1);
      expect(await pending()).toBe(0);
      expect(await recipients(event.data.groupId)).toEqual([first]);
      expect(await recipients(old.data.groupId)).toEqual([]);
    } finally {
      await raw.del('expenses.events');
      consumer.close();
      raw.disconnect();
      vi.unstubAllEnvs();
    }
  });
});
