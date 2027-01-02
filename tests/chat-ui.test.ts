import { describe, expect, it, vi } from 'vitest';
import { createChatApi, type ChatMessage } from '../packages/chat-ui/api';
import { chatProblem, mergeNewest } from '../packages/chat-ui/useChat';
import { answerNames } from '../packages/events-ui/screen';

const message = (id: string): ChatMessage => ({ id, senderId: 'a', body: id, createdAt: '2027-01-15T12:00:00Z' });
const page = (ids: string, nextCursor?: string) => ({ items: [...ids].map(message), nextCursor });
const ids = (loaded: { items: ChatMessage[] }) => loaded.items.map(item => item.id).join('');

describe('chat pages', () => {
  it('invalidates older cached messages after a moderation refresh', () => {
    const loaded = { items: [...'abcd'].map(message), cursor: '2' };
    expect(mergeNewest(loaded, page('ed', '9'), true)).toEqual({ items: [...'de'].map(message), cursor: '9' });
  });
  it('shows the newest page oldest first and keeps the older pages it still touches', () => {
    const first = mergeNewest({ items: [] }, page('dcb', '9'));
    expect(ids(first)).toBe('bcd');
    expect(first.cursor).toBe('9');

    const withOlder = { items: [...'abcd'].map(message), cursor: '2' };
    const next = mergeNewest(withOlder, page('edcb', '9'));
    expect(ids(next)).toBe('abcde');
    expect(next.cursor).toBe('2');
  });

  it('drops a deleted message and starts again when messages would be missing in between', () => {
    const loaded = { items: [...'abcd'].map(message), cursor: '2' };
    expect(ids(mergeNewest(loaded, page('dba', '1')))).toBe('abd');
    expect(mergeNewest(loaded, page('zyx', '20'))).toEqual({ items: [...'xyz'].map(message), cursor: '20' });
    expect(mergeNewest(loaded, page(''))).toEqual({ items: [], cursor: undefined });
  });
});

it('sends the member token and one key per message, and keeps the refusal status', async () => {
  const send = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(message('a')), { status: 201 }));
  const session = { identity: undefined, access: async () => 'token' };
  const api = createChatApi({ origin: 'https://api.test', groupId: 'g', session, fetch: send });
  const { signal } = new AbortController();

  await api.send('Hi', 'key-1', signal);
  expect(send.mock.calls[0][0]).toBe('https://api.test/v1/groups/g/messages');
  expect(send.mock.calls[0][1]).toMatchObject({
    method: 'POST',
    body: '{"body":"Hi"}',
    credentials: 'omit',
    headers: { Authorization: 'Bearer token', 'Idempotency-Key': 'key-1' },
  });

  send.mockResolvedValueOnce(new Response('{}', { status: 429 }));
  await expect(api.send('Hi', 'key-2', signal)).rejects.toMatchObject({ status: 429 });
  expect(chatProblem(429)).toContain('too quickly');

  send.mockResolvedValueOnce(new Response(JSON.stringify({ code: 'CHAT_DISABLED' }), { status: 403 }));
  await expect(api.send('Hi', 'key-3', signal)).rejects.toMatchObject({ status: 403, code: 'CHAT_DISABLED' });
  expect(chatProblem(403, 'CHAT_DISABLED')).toContain('group policy');
  expect(chatProblem(403)).toContain('delete this message');

  send.mockResolvedValueOnce(new Response(null, { status: 204 }));
  await expect(api.remove('m', signal)).resolves.toBeUndefined();
});

it('names who answered an event, with the reader as You', () => {
  const members = [
    { userId: 'a', role: 'owner', displayName: 'Asha' },
    { userId: 'b', role: 'member', displayName: 'Bala' },
  ];
  const rsvps = [
    { userId: 'a', choice: 'yes' as const },
    { userId: 'b', choice: 'yes' as const },
    { userId: 'gone', choice: 'no' as const },
  ];

  expect(answerNames(rsvps, members, 'b')).toEqual(['Yes: Asha, You', 'No: Member']);
  expect(answerNames([], members)).toEqual([]);
});
