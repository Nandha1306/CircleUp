import { expect, it, vi } from 'vitest';
import { createMobileApi } from '../apps/mobile/features/auth/api';
import { filterInbox, mergeInbox, type InboxItem } from '../packages/notifications/inbox';

const id = '11111111-1111-4111-8111-111111111111';
const groupId = '22222222-2222-4222-8222-222222222222';
const base = 'https://example.invalid/v1';
const notice: InboxItem = {
  id, kind: 'event.reminder_due', title: 'Group event reminder', read: false,
  createdAt: '2026-12-24T09:00:00.000Z', groupId,
};

it('loads approved inbox fields through the gateway and marks a notice read with the current session', async () => {
  const transport = vi.fn().mockResolvedValueOnce(Response.json({ items: [notice], nextCursor: 'next' }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const api = createMobileApi(base, transport);
  expect(await api.notices('sample', 'a+b')).toEqual({ items: [notice], nextCursor: 'next' });
  expect(transport.mock.calls[0][0]).toBe(base + '/notifications?limit=25&cursor=a%2Bb');
  await api.markRead('renewed', id);
  expect(transport.mock.calls[1][0]).toBe(base + '/notifications/' + id + '/read');
  expect(transport.mock.calls[1][1]).toMatchObject({
    method: 'PUT', credentials: 'omit', headers: { Authorization: 'Bearer renewed' },
  });
});

it('rejects malformed approved notice fields and unsafe read paths', async () => {
  const transport = vi.fn().mockResolvedValueOnce(Response.json({ items: [{ ...notice, kind: undefined }] }));
  const api = createMobileApi(base, transport);
  await expect(api.notices('sample')).rejects.toMatchObject({ status: 503, code: 'INVALID_RESPONSE' });
  await expect(api.markRead('sample', '../groups')).rejects.toMatchObject({ status: 400 });
  expect(transport).toHaveBeenCalledTimes(1);
});

it('reads and replaces settings through the gateway and refuses an incomplete answer', async () => {
  const settings = { email: false, push: true, mutedGroupIds: [groupId] };
  const transport = vi.fn().mockImplementationOnce(async () => Response.json(settings))
    .mockImplementationOnce(async () => Response.json(settings))
    .mockImplementationOnce(async () => Response.json({ email: false, push: true }));
  const api = createMobileApi(base, transport);
  expect(await api.preferences('sample')).toEqual(settings);
  expect(await api.savePreferences('sample', settings)).toEqual(settings);
  expect(transport.mock.calls.map(call => [call[0], call[1].method, call[1].body])).toEqual([
    [base + '/notifications/preferences', 'GET', undefined],
    [base + '/notifications/preferences', 'PUT', JSON.stringify(settings)],
  ]);
  await expect(api.preferences('sample')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
});

it('merges overlapping pages by id and preserves a previously read item', () => {
  const first: InboxItem = { ...notice, read: true };
  const other: InboxItem = { ...notice, id: groupId, read: false };
  const overlap: InboxItem = { ...notice, read: false, title: 'Updated title' };
  expect(mergeInbox([first], [overlap, other])).toEqual([
    { ...overlap, read: true }, other,
  ]);
});

it('filters all, read and unread loaded items', () => {
  const items = [notice, { ...notice, id: groupId, read: true }];
  expect(filterInbox(items, 'all')).toEqual(items);
  expect(filterInbox(items, 'read')).toEqual([items[1]]);
  expect(filterInbox(items, 'unread')).toEqual([items[0]]);
});
