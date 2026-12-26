import { describe, expect, it, vi } from 'vitest';
import { createExpenseApi } from '../packages/expenses-ui/api';
import { definitiveSplitFailure, reconcileStudents, SplitAttempts } from '../packages/expenses-ui/teacher-split-state';
import type { ExpenseDraft } from '../packages/expenses-ui/form';
import type { MemberSessionAccess } from '../packages/member-ui/session';

describe('teacher split form', () => {
  it('drops departed selections on reload and preserves current amounts', () => {
    const draft: ExpenseDraft = {
      description: 'Lunch', payerId: 'teacher', total: '10', mode: 'fixed',
      participants: {
        a: { selected: true, value: '6' },
        b: { selected: true, value: '4' },
      },
    };
    expect(reconcileStudents(draft, [{ userId: 'a' }])).toEqual({
      ...draft, participants: { a: { selected: true, value: '6' } },
    });
    expect(draft.participants.b.selected).toBe(true);
  });

  it('keeps retry keys for timeouts, rate limits and server failures', () => {
    for (const status of [408, 429, 500, 503]) expect(definitiveSplitFailure(status)).toBe(false);
    for (const status of [400, 401, 403, 409]) expect(definitiveSplitFailure(status)).toBe(true);
    const attempts = new SplitAttempts();
    let next = 0;
    const create = () => 'key-' + ++next;
    expect(attempts.keyFor('split', create)).toBe('key-1');
    attempts.failed('split', 408);
    expect(attempts.keyFor('split', create)).toBe('key-1');
    attempts.completed('split');
    expect(attempts.keyFor('split', create)).toBe('key-2');
  });

  it('uses authenticated teacher endpoints and discards a response after a session change', async () => {
    const session: MemberSessionAccess = {
      identity: { userId: 'teacher', sessionId: 'one', email: 'teacher@example.test', expiresAt: 100 },
      access: async () => 'token',
    };
    const send = vi.fn(async () => {
      session.identity = { ...session.identity!, sessionId: 'two' };
      return Response.json({ currency: 'INR', students: [] });
    });
    const api = createExpenseApi({ origin: 'https://example.test', groupId: 'school', session, fetch: send });
    await expect(api.context(new AbortController().signal)).rejects.toMatchObject({ status: 401 });
    expect(send.mock.calls[0]).toBeDefined();
    expect(send).toHaveBeenCalledWith(
      'https://example.test/v1/groups/school/teacher-splits/context',
      expect.objectContaining({ method: 'GET', cache: 'no-store' }),
    );
  });
});
