import type { MemberSessionAccess } from '../member-ui/session';
import {
  ExpenseRequestError,
  type Balances,
  type PaymentReminder,
  type Expense,
  type ExpenseApi,
  type ExpensePage,
  type ExpenseInput,
  type ReceivedSettlementInput,
  type Settlement,
  type SettlementPage,
} from './model';

export type TeacherSplitContext = {
  currency: string;
  students: { userId: string; displayName: string }[];
};

export type TeacherSplitApi = {
  context(signal: AbortSignal): Promise<TeacherSplitContext>;
  split(input: ExpenseInput, key: string, signal: AbortSignal): Promise<Expense>;
};

/** Send requests for one signed-in member and group. */
export function createExpenseApi({
  origin,
  groupId,
  session,
  fetch: send = fetch,
}: {
  origin: string;
  groupId: string;
  session: MemberSessionAccess;
  fetch?: typeof fetch;
}): ExpenseApi & TeacherSplitApi {
  const base = origin.replace(/\/$/, '') + '/v1/groups/' + encodeURIComponent(groupId);
  const identity = session.identity;

  /** One authenticated request with a 10 second limit; a key makes writes retry-safe. */
  async function request<T>(
    path: string,
    signal: AbortSignal,
    body?: object,
    key?: string,
    method: 'GET' | 'POST' | 'PUT' | 'DELETE' = key ? 'POST' : 'GET',
  ): Promise<T> {
    const controller = new AbortController();

    /** Abort this request when the caller cancels or time runs out. */
    const cancel = () => controller.abort();

    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    const timer = setTimeout(cancel, 10000);

    try {
      const token = await session.access(controller.signal);
      if (controller.signal.aborted) throw new ExpenseRequestError(503);

      // Refuse to act if the signed-in account changed since this client was created.
      if (
        !identity ||
        session.identity?.sessionId !== identity.sessionId ||
        session.identity?.userId !== identity.userId
      ) {
        throw new ExpenseRequestError(401);
      }

      const response = await send(base + path, {
        method,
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

      if (!response.ok) {
        let code: string | undefined;
        try {
          const problem = await response.json() as { code?: unknown };
          if (typeof problem?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(problem.code)) {
            code = problem.code;
          }
        } catch { /* Keep only status when error body is not JSON. */ }
        throw new ExpenseRequestError(response.status, code);
      }
      if (response.status === 204) return undefined as T;
      const result = await response.json() as T;

      if (controller.signal.aborted) throw new ExpenseRequestError(503);

      if (
        session.identity?.sessionId !== identity?.sessionId ||
        session.identity?.userId !== identity?.userId
      ) {
        throw new ExpenseRequestError(401);
      }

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
    remind: (recipientId, key, signal) =>
      request<PaymentReminder>('/payment-reminders', signal, { recipientId }, key),

    /** Read the current authorized school roster. */
    context: signal => request<TeacherSplitContext>('/teacher-splits/context', signal),

    /** Save through the teacher-only expense operation. */
    split: (input, key, signal) => request<Expense>('/teacher-splits', signal, input, key),

    /** Read every member's net balance. */
    balances: signal => request<Balances>('/balances', signal),

    /** Read a page of expenses. */
    list: (cursor, signal) =>
      request<ExpensePage>('/expenses' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''), signal),

    /** Read a page of recorded payments. */
    settlements: (cursor, signal) =>
      request<SettlementPage>(
        '/settlements' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
        signal,
      ),

    /** Confirm, as the recipient, that a payment arrived. */
    confirm: (id, key, signal) =>
      request<Settlement>('/settlements/' + encodeURIComponent(id) + '/confirm', signal, undefined, key),

    /** Record a payment already received from a departed debtor. */
    received: (input: ReceivedSettlementInput, key, signal) =>
      request<Settlement>('/settlements/received', signal, input, key),

    /** Withdraw one of this member's pending payments. */
    cancel: (id, key, signal) =>
      request<void>('/settlements/' + encodeURIComponent(id) + '/cancel', signal, undefined, key),

    /** Refuse one pending payment addressed to this member. */
    reject: (id, key, signal) =>
      request<void>('/settlements/' + encodeURIComponent(id) + '/reject', signal, undefined, key),

    /** Save a new expense. */
    create: (input, key, signal) => request<Expense>('/expenses', signal, input, key, 'POST'),

    /** Edit an unlocked expense. */
    edit: (id, input, key, signal) =>
      request<Expense>('/expenses/' + encodeURIComponent(id), signal, input, key, 'PUT'),

    /** Soft-delete an unlocked expense while retaining history. */
    remove: (id, key, signal) =>
      request<Expense>('/expenses/' + encodeURIComponent(id), signal, undefined, key, 'DELETE'),

    /** Record a payment made to another member. */
    settle: (input, key, signal) => request<Settlement>('/settlements', signal, input, key, 'POST'),
  };
}
