import {
  ExpenseRequestError,
  type Balances,
  type Expense,
  type ExpenseApi,
  type ExpenseInput,
  type ReceivedSettlementInput,
  type SettlementInput,
} from './model';

/** The kind of request currently in flight. */
export type ExpenseAction =
  | 'load'
  | 'create'
  | 'edit'
  | 'delete'
  | 'settle'
  | 'confirm'
  | 'remind';

/** The error screen category for retry and design-aligned copy. */
export type ExpenseErrorKind =
  | ExpenseAction
  | 'more'
  | 'moreSettlements'
  | 'removed'
  | 'session';

/** Everything the expenses screen draws. */
export type ExpenseState = {
  balances?: Balances;
  items: Expense[];
  settlements: import('./model').Settlement[];
  settlementCursor?: string;
  loadingSettlements: boolean;
  nextCursor?: string;
  loading: boolean;
  loadingMore: boolean;
  saving: boolean;
  activeAction?: ExpenseAction;
  errorKind?: ExpenseErrorKind;
  retryable: boolean;
  notice: string;
};

/** Map a write kind to the user-facing action category. */
function writeAction(
  kind:
    | 'expense'
    | 'edit'
    | 'delete'
    | 'settlement'
    | 'settlement-received'
    | 'confirmation'
    | 'cancel'
    | 'reject',
): ExpenseAction {
  if (kind === 'expense') return 'create';
  if (kind === 'edit') return 'edit';
  if (kind === 'delete') return 'delete';
  if (kind === 'settlement' || kind === 'settlement-received') return 'settle';
  return 'confirm';
}

/** Return the error heading matching the failed action. */
function failureHeading(kind: ExpenseAction): string {
  switch (kind) {
    case 'load':
      return "We couldn't load expenses.";
    case 'create':
      return "We couldn't save the expense.";
    case 'edit':
      return "We couldn't save your changes.";
    case 'delete':
      return "We couldn't delete the expense.";
    case 'settle':
      return "We couldn't mark it settled.";
    case 'confirm':
      return "We couldn't save your answer.";
    case 'remind':
      return "We couldn't send the reminder.";
  }
}

/** A unique key for one write, with a fallback where randomUUID is unavailable. */
function retryKey(): string {
  return globalThis.crypto?.randomUUID?.() ??
    'expense-' +
      Date.now().toString(36) +
      '-' +
      Math.random().toString(36).slice(2) +
      '-' +
      Math.random().toString(36).slice(2);
}

/** Own requests for one group. Disposing invalidates even responses from transports that ignore abort. */
export class ExpenseController {
  private state: ExpenseState = {
    items: [],
    settlements: [],
    loadingSettlements: false,
    loading: false,
    loadingMore: false,
    saving: false,
    retryable: false,
    notice: '',
  };

  private listeners = new Set<() => void>();
  private lifetime = new AbortController();
  private readVersion = 0;
  private pending = new Map<string, string>();
  private writing = false;
  private lastRetry?: () => Promise<boolean>;

  /** Takes the server calls; the retry-key maker can be replaced in tests. */
  constructor(
    private readonly api: ExpenseApi,
    private readonly newKey: () => string = retryKey,
  ) {}

  /** Current state, read by React. */
  getState = (): ExpenseState => this.state;

  /** Let React be told about changes; returns the unsubscribe function. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Merge the changes into the state and notify the screen. */
  private update(patch: Partial<ExpenseState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** Begin a fresh lifetime after React's development effect cleanup. */
  start() {
    if (this.lifetime.signal.aborted) this.lifetime = new AbortController();
    return this.refresh();
  }

  /** Retry the most recent retryable request using its preserved idempotency key. */
  async retry(): Promise<boolean> {
    if (!this.lastRetry || this.lifetime.signal.aborted) return false;
    return this.lastRetry();
  }

  /** Cancel everything and forget all data when the screen closes. */
  dispose() {
    this.lifetime.abort();
    this.readVersion++;
    this.pending.clear();
    this.writing = false;
    this.lastRetry = undefined;

    this.state = {
      items: [],
      settlements: [],
      loadingSettlements: false,
      loading: false,
      loadingMore: false,
      saving: false,
      retryable: false,
      notice: '',
    };
  }

  /** On 401 or 403, wipe the data and explain why; true when that happened. */
  private accessDenied(error: unknown): boolean {
    if (!(error instanceof ExpenseRequestError) || (error.status !== 401 && error.status !== 403)) {
      return false;
    }

    this.readVersion++;
    this.lastRetry = undefined;

    this.update({
      balances: undefined,
      items: [],
      nextCursor: undefined,
      settlements: [],
      settlementCursor: undefined,
      loading: false,
      loadingMore: false,
      loadingSettlements: false,
      activeAction: undefined,
      errorKind: error.status === 401 ? 'session' : 'removed',
      retryable: false,
      notice:
        error.status === 401
          ? 'Your session has expired. Sign in again.'
          : 'You are no longer a member. You left this circle or the owner removed you.',
    });

    return true;
  }

  /** Reload balances, expenses and payments together. */
  async refresh() {
    const signal = this.lifetime.signal;
    if (signal.aborted) return;
    const version = ++this.readVersion;
    this.lastRetry = undefined;

    this.update({
      loading: true,
      loadingMore: false,
      loadingSettlements: false,
      activeAction: 'load',
      errorKind: undefined,
      retryable: false,
      notice: '',
    });

    try {
      const [balances, page, settlements] = await Promise.all([
        this.api.balances(signal),
        this.api.list(undefined, signal),
        this.api.settlements(undefined, signal),
      ]);

      if (signal.aborted || version !== this.readVersion) return;
      if (!/^[A-Z]{3}$/.test(balances.currency)) throw new Error('Invalid currency');

      this.update({
        balances,
        items: page.items,
        nextCursor: page.nextCursor,
        settlements: settlements.items,
        settlementCursor: settlements.nextCursor,
        loading: false,
        activeAction: undefined,
        errorKind: undefined,
        retryable: false,
      });
    } catch (error) {
      if (signal.aborted || version !== this.readVersion || this.accessDenied(error)) return;

      this.lastRetry = async () => {
        await this.refresh();
        return Boolean(this.state.balances);
      };

      this.update({
        balances: undefined,
        items: [],
        nextCursor: undefined,
        settlements: [],
        settlementCursor: undefined,
        loading: false,
        activeAction: undefined,
        errorKind: 'load',
        retryable: true,
        notice: `${failureHeading('load')} Check your connection. Nothing you did is lost.`,
      });
    }
  }

  /**
   * Reload because somebody else changed something. Unlike refresh(), it keeps the message on
   * screen, keeps older pages already loaded, and keeps the data (and typed forms) if it fails.
   */
  async sync() {
    const signal = this.lifetime.signal;
    if (signal.aborted) return;
    // With nothing on screen there is nothing to protect.
    if (!this.state.balances) return this.refresh();
    const version = ++this.readVersion;

    try {
      const [balances, items, settlements] = await Promise.all([
        this.api.balances(signal),
        this.reread(this.state.items, cursor => this.api.list(cursor, signal)),
        this.reread(this.state.settlements, cursor => this.api.settlements(cursor, signal)),
      ]);

      if (signal.aborted || version !== this.readVersion) return;
      if (!/^[A-Z]{3}$/.test(balances.currency)) throw new Error('Invalid currency');

      this.update({
        balances,
        items: items.items,
        nextCursor: items.nextCursor,
        settlements: settlements.items,
        settlementCursor: settlements.nextCursor,
        loading: false,
        loadingMore: false,
        loadingSettlements: false,
      });
    } catch (error) {
      if (signal.aborted || version !== this.readVersion || this.accessDenied(error)) return;
      this.update({ loading: false, loadingMore: false, loadingSettlements: false });
    }
  }

  /** Read pages from the top until every row already on screen is included again. */
  private async reread<T extends { id: string }>(
    shown: T[],
    read: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>,
  ) {
    let page = await read(undefined);
    const items = [...page.items];
    const missing = new Set(shown.map(item => item.id));

    for (const item of items) missing.delete(item.id);

    // shortcut: at most ten more pages (250 rows); page by time range if a circle outgrows that.
    for (let extra = 0; missing.size && page.nextCursor && extra < 10; extra++) {
      page = await read(page.nextCursor);

      for (const item of page.items) {
        items.push(item);
        missing.delete(item.id);
      }
    }

    return { items, nextCursor: page.nextCursor };
  }

  /** Load the next page of expenses. */
  async more() {
    const { nextCursor, loading, loadingMore } = this.state;
    const signal = this.lifetime.signal;

    if (!nextCursor || loading || loadingMore || signal.aborted) return;
    const version = this.readVersion;

    this.update({ loadingMore: true, errorKind: undefined, retryable: false, notice: '' });

    try {
      const page = await this.api.list(nextCursor, signal);
      if (signal.aborted || version !== this.readVersion) return;
      const seen = new Set(this.state.items.map(item => item.id));
      this.lastRetry = undefined;

      this.update({
        items: [...this.state.items, ...page.items.filter(item => !seen.has(item.id))],
        nextCursor: page.nextCursor,
        loadingMore: false,
      });
    } catch (error) {
      if (signal.aborted || version !== this.readVersion || this.accessDenied(error)) return;
      this.lastRetry = async () => {
        await this.more();
        return this.state.errorKind !== 'more';
      };
      this.update({
        loadingMore: false,
        errorKind: 'more',
        retryable: true,
        notice: "We couldn't load more expenses. Check your connection. Nothing you did is lost.",
      });
    }
  }

  /** Load the next page of payments. */
  async moreSettlements() {
    const { settlementCursor, loading, loadingSettlements } = this.state;
    const signal = this.lifetime.signal;

    if (!settlementCursor || loading || loadingSettlements || signal.aborted) return;
    const version = this.readVersion;

    this.update({ loadingSettlements: true, errorKind: undefined, retryable: false, notice: '' });

    try {
      const page = await this.api.settlements(settlementCursor, signal);
      if (signal.aborted || version !== this.readVersion) return;
      const seen = new Set(this.state.settlements.map(item => item.id));
      this.lastRetry = undefined;

      this.update({
        settlements: [...this.state.settlements, ...page.items.filter(item => !seen.has(item.id))],
        settlementCursor: page.nextCursor,
        loadingSettlements: false,
      });
    } catch (error) {
      if (signal.aborted || version !== this.readVersion || this.accessDenied(error)) return;
      this.lastRetry = async () => {
        await this.moreSettlements();
        return this.state.errorKind !== 'moreSettlements';
      };
      this.update({
        loadingSettlements: false,
        errorKind: 'moreSettlements',
        retryable: true,
        notice: "We couldn't load more payments. Check your connection. Nothing you did is lost.",
      });
    }
  }

  /** Send a reminder without reloading or discarding the balance screen. */
  async remind(recipientId: string): Promise<boolean> {
    const signal = this.lifetime.signal;
    if (this.writing || signal.aborted || !this.state.balances) return false;
    const fingerprint = 'reminder:' + recipientId;
    const key = this.pending.get(fingerprint) ?? this.newKey();
    this.pending.set(fingerprint, key);
    this.writing = true;
    this.lastRetry = undefined;
    this.update({
      saving: true,
      activeAction: 'remind',
      errorKind: undefined,
      retryable: false,
      notice: '',
    });
    try {
      await this.api.remind(recipientId, key, signal);
      if (signal.aborted) return false;
      this.pending.delete(fingerprint);
      this.update({ notice: 'Payment reminder sent.' });
      return true;
    } catch (error) {
      if (signal.aborted) return false;
      const status = error instanceof ExpenseRequestError ? error.status : 503;
      const definitive = status >= 400 && status < 500 && status !== 408;
      if (definitive) {
        this.pending.delete(fingerprint);
        this.lastRetry = undefined;
        this.update({
          errorKind: undefined,
          retryable: false,
          notice: status === 429
            ? 'A reminder was sent within the last 24 hours.'
            : 'Payment reminder rejected. Refresh expenses to check the balance and access.',
        });
      } else {
        this.lastRetry = () => this.remind(recipientId);
        this.update({
          errorKind: 'remind',
          retryable: true,
          notice: `${failureHeading('remind')} Check your connection. Nothing you did is lost.`,
        });
      }
      return false;
    } finally {
      if (!signal.aborted) {
        this.writing = false;
        this.update({ saving: false, activeAction: undefined });
      }
    }
  }

  /** Confirm a received payment. */
  confirm(id: string) {
    return this.write('confirmation', { id }, (key, signal) => this.api.confirm(id, key, signal));
  }

  /** Save a new expense. */
  create(input: ExpenseInput) {
    return this.write('expense', input, (key, signal) => this.api.create(input, key, signal));
  }

  /** Edit an unlocked expense as its creator or the circle owner. */
  edit(id: string, input: ExpenseInput) {
    return this.write('edit', { id, input }, (key, signal) => this.api.edit(id, input, key, signal));
  }

  /** Soft-delete an unlocked expense while keeping it in history. */
  remove(id: string) {
    return this.write('delete', { id }, (key, signal) => this.api.remove(id, key, signal));
  }

  /** Record a payment. */
  settle(input: SettlementInput) {
    return this.write('settlement', input, (key, signal) => this.api.settle(input, key, signal));
  }

  /** Record money received from a departed debtor. */
  receive(input: ReceivedSettlementInput) {
    return this.write('settlement-received', input, (key, signal) =>
      this.api.received(input, key, signal));
  }

  /** Cancel one pending payment sent by this member. */
  cancel(id: string) {
    return this.write('cancel', { id }, (key, signal) => this.api.cancel(id, key, signal));
  }

  /** Reject one pending payment addressed to this member. */
  reject(id: string) {
    return this.write('reject', { id }, (key, signal) => this.api.reject(id, key, signal));
  }

  /** Do one write at a time, reusing its key on retry so it is never applied twice. */
  private async write(
    kind: 'expense' | 'edit' | 'delete' | 'settlement' | 'settlement-received' |
      'confirmation' | 'cancel' | 'reject',
    input: object,
    send: (key: string, signal: AbortSignal) => Promise<unknown>,
  ): Promise<boolean> {
    const signal = this.lifetime.signal;
    if (this.writing || signal.aborted || !this.state.balances) return false;
    const fingerprint = kind + JSON.stringify(input);
    const key = this.pending.get(fingerprint) ?? this.newKey();
    const action = writeAction(kind);

    this.pending.set(fingerprint, key);
    this.writing = true;
    this.lastRetry = undefined;
    this.update({
      saving: true,
      activeAction: action,
      errorKind: undefined,
      retryable: false,
      notice: '',
    });

    try {
      await send(key, signal);
      if (signal.aborted) return false;
      this.pending.delete(fingerprint);
      await this.refresh();
      if (signal.aborted) return false;

      const message =
        kind === 'expense'
          ? 'Expense saved.'
          : kind === 'edit'
            ? 'Expense updated.'
            : kind === 'delete'
              ? 'Expense deleted and kept in history.'
              : kind === 'confirmation'
                ? 'Payment confirmed.'
                : kind === 'cancel'
                  ? 'Payment cancelled.'
                  : kind === 'reject'
                    ? 'Payment rejected.'
                    : kind === 'settlement-received'
                      ? 'Payment received and recorded.'
                      : 'Payment recorded. The recipient must confirm it before balances change.';

      this.update({
        notice: this.state.balances
          ? message
          : message + ' Refresh failed. Try refreshing to see current balances.',
      });

      return true;
    } catch (error) {
      if (signal.aborted) return false;

      // Permission or lock rejections on edit/delete keep the screen visible with a clear notice.
      if (
        (kind === 'edit' || kind === 'delete') &&
        error instanceof ExpenseRequestError &&
        (error.status === 403 || error.status === 409)
      ) {
        if (error.status !== 403 || error.code === 'EXPENSE_ACCESS_DENIED') {
          this.pending.delete(fingerprint);
          this.lastRetry = undefined;

          const notice =
            error.code === 'EXPENSE_LOCKED'
              ? 'This expense is locked because a later settlement exists. Add a new expense instead.'
              : error.code === 'EXPENSE_DELETED'
                ? 'This expense has already been deleted.'
                : error.code === 'EXPENSE_ACCESS_DENIED'
                  ? 'Only the expense creator or circle owner can change this expense.'
                  : error.code === 'PAST_MEMBER_SHARE'
                    ? 'A past member’s share cannot increase, and they cannot be the payer.'
                    : 'Request rejected. Refresh and try again.';

          if (error.code === 'EXPENSE_LOCKED' || error.code === 'EXPENSE_DELETED') {
            await this.refresh();
            if (signal.aborted) return false;
          }

          this.update({ errorKind: undefined, retryable: false, notice });
          return false;
        }
      }

      if (this.accessDenied(error)) return false;

      // A plain 4xx means the server refused, so a later try is a new request.
      const definitive =
        error instanceof ExpenseRequestError &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408 &&
        error.status !== 429;

      if (definitive) {
        this.pending.delete(fingerprint);
        this.lastRetry = undefined;
        this.update({
          errorKind: undefined,
          retryable: false,
          notice:
            kind === 'settlement' && error.code === 'SETTLEMENT_BALANCE_EXCEEDED'
              ? 'You already recorded this payment. Wait for them to confirm it, or cancel it first.'
              : 'Request rejected. Check the details and try again.',
        });
      } else {
        this.lastRetry = () => this.write(kind, input, send);
        this.update({
          errorKind: action,
          retryable: true,
          notice: `${failureHeading(action)} Check your connection. Nothing you did is lost.`,
        });
      }

      return false;
    } finally {
      if (!signal.aborted) {
        this.writing = false;
        this.update({ saving: false, activeAction: undefined });
      }
    }
  }
}
