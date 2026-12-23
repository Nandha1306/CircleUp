import type { MemberSessionAccess } from '../member-ui/session';
import { ExpenseRequestError, type Balances, type Expense, type ExpenseApi, type ExpensePage,
  type Settlement, type SettlementPage } from './model';

/** Send requests for one signed-in member and group. */
export function createExpenseApi({ origin, groupId, session, fetch: send = fetch }: {
  origin: string;
  groupId: string;
  session: MemberSessionAccess;
  fetch?: typeof fetch;
}): ExpenseApi {
  const base = origin.replace(/\/$/, '') + '/v1/groups/' + encodeURIComponent(groupId);
  const identity = session.identity;

  async function request<T>(
    path: string, signal: AbortSignal, body?: object, key?: string,
  ): Promise<T> {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    const timer = setTimeout(cancel, 10000);
    try {
      const token = await session.access(controller.signal);
      if (controller.signal.aborted) throw new ExpenseRequestError(503);
      if (!identity || session.identity?.sessionId !== identity.sessionId ||
          session.identity?.userId !== identity.userId) throw new ExpenseRequestError(401);
      const response = await send(base + path, {
        method: key ? 'POST' : 'GET',
        signal: controller.signal,
        credentials: 'omit',
        cache: 'no-store',
        headers: {
          Authorization: 'Bearer ' + token,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(key ? { 'Idempotency-Key': key } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) throw new ExpenseRequestError(response.status);
      const result = await response.json() as T;
      if (controller.signal.aborted) throw new ExpenseRequestError(503);
      if (session.identity?.sessionId !== identity?.sessionId ||
          session.identity?.userId !== identity?.userId) throw new ExpenseRequestError(401);
      return result;
    } catch (error) {
      if (error instanceof ExpenseRequestError) throw error;
      const status = (error as { status?: number } | null)?.status;
      throw new ExpenseRequestError(status === 401 ? 401 : 503);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  }

  return {
    balances: signal => request<Balances>('/balances', signal),
    list: (cursor, signal) => request<ExpensePage>(
      '/expenses' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''), signal,
    ),
    settlements: (cursor, signal) => request<SettlementPage>(
      '/settlements' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''), signal,
    ),
    confirm: (id, key, signal) => request<Settlement>(
      '/settlements/' + encodeURIComponent(id) + '/confirm', signal, undefined, key,
    ),
    create: (input, key, signal) => request<Expense>('/expenses', signal, input, key),
    settle: (input, key, signal) => request<Settlement>('/settlements', signal, input, key),
  };
}
