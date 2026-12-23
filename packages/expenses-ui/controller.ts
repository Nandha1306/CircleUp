import { ExpenseRequestError, type Balances, type Expense, type ExpenseApi, type ExpenseInput,
  type SettlementInput } from './model';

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
  notice: string;
};

function retryKey(): string {
  return globalThis.crypto?.randomUUID?.() ??
    'expense-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2) +
    '-' + Math.random().toString(36).slice(2);
}

/** Own requests for one group. Disposing invalidates even responses from transports that ignore abort. */
export class ExpenseController {
  private state: ExpenseState = { items: [], settlements: [], loadingSettlements: false, loading: false, loadingMore: false, saving: false, notice: '' };
  private listeners = new Set<() => void>();
  private lifetime = new AbortController();
  private readVersion = 0;
  private pending = new Map<string, string>();
  private writing = false;

  constructor(private readonly api: ExpenseApi, private readonly newKey: () => string = retryKey) {}

  getState = (): ExpenseState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private update(patch: Partial<ExpenseState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** Begin a fresh lifetime after React's development effect cleanup. */
  start() {
    if (this.lifetime.signal.aborted) this.lifetime = new AbortController();
    return this.refresh();
  }

  dispose() {
    this.lifetime.abort();
    this.readVersion++;
    this.pending.clear();
    this.writing = false;
    this.state = { items: [], settlements: [], loadingSettlements: false, loading: false, loadingMore: false, saving: false, notice: '' };
  }

  private accessDenied(error: unknown): boolean {
    if (!(error instanceof ExpenseRequestError) || (error.status !== 401 && error.status !== 403)) return false;
    this.readVersion++;
    this.update({
      balances: undefined, items: [], nextCursor: undefined, settlements: [], settlementCursor: undefined,
      loading: false, loadingMore: false, loadingSettlements: false,
      notice: error.status === 401 ? 'Your session has expired. Sign in again.' : 'You no longer have access to these expenses.',
    });
    return true;
  }

  async refresh() {
    const signal = this.lifetime.signal;
    if (signal.aborted) return;
    const version = ++this.readVersion;
    this.update({ loading: true, loadingMore: false, loadingSettlements: false, notice: '' });
    try {
      const [balances, page, settlements] = await Promise.all([
        this.api.balances(signal), this.api.list(undefined, signal), this.api.settlements(undefined, signal),
      ]);
      if (signal.aborted || version !== this.readVersion) return;
      if (!/^[A-Z]{3}$/.test(balances.currency)) throw new Error('Invalid currency');
      this.update({ balances, items: page.items, nextCursor: page.nextCursor,
        settlements: settlements.items, settlementCursor: settlements.nextCursor, loading: false });
    } catch (error) {
      if (signal.aborted || version !== this.readVersion || this.accessDenied(error)) return;
      this.update({ balances: undefined, items: [], nextCursor: undefined, settlements: [],
        settlementCursor: undefined, loading: false,
        notice: 'Expenses are unavailable. Try refreshing.' });
    }
  }

  async more() {
    const { nextCursor, loading, loadingMore } = this.state;
    const signal = this.lifetime.signal;
    if (!nextCursor || loading || loadingMore || signal.aborted) return;
    const version = this.readVersion;
    this.update({ loadingMore: true, notice: '' });
    try {
      const page = await this.api.list(nextCursor, signal);
      if (signal.aborted || version !== this.readVersion) return;
      const seen = new Set(this.state.items.map(item => item.id));
      this.update({ items: [...this.state.items, ...page.items.filter(item => !seen.has(item.id))],
        nextCursor: page.nextCursor, loadingMore: false });
    } catch (error) {
      if (signal.aborted || version !== this.readVersion || this.accessDenied(error)) return;
      this.update({ loadingMore: false, notice: 'Could not load more expenses. Try again.' });
    }
  }

  async moreSettlements() {
    const { settlementCursor, loading, loadingSettlements } = this.state;
    const signal = this.lifetime.signal;
    if (!settlementCursor || loading || loadingSettlements || signal.aborted) return;
    const version = this.readVersion;
    this.update({ loadingSettlements: true, notice: '' });
    try {
      const page = await this.api.settlements(settlementCursor, signal);
      if (signal.aborted || version !== this.readVersion) return;
      const seen = new Set(this.state.settlements.map(item => item.id));
      this.update({ settlements: [...this.state.settlements, ...page.items.filter(item => !seen.has(item.id))],
        settlementCursor: page.nextCursor, loadingSettlements: false });
    } catch (error) {
      if (signal.aborted || version !== this.readVersion || this.accessDenied(error)) return;
      this.update({ loadingSettlements: false, notice: 'Could not load more payments. Try again.' });
    }
  }

  confirm(id: string) {
    return this.write('confirmation', { id }, (key, signal) => this.api.confirm(id, key, signal));
  }

  create(input: ExpenseInput) {
    return this.write('expense', input, (key, signal) => this.api.create(input, key, signal));
  }

  settle(input: SettlementInput) {
    return this.write('settlement', input, (key, signal) => this.api.settle(input, key, signal));
  }

  private async write(
    kind: 'expense' | 'settlement' | 'confirmation', input: object,
    send: (key: string, signal: AbortSignal) => Promise<unknown>,
  ): Promise<boolean> {
    const signal = this.lifetime.signal;
    if (this.writing || signal.aborted || !this.state.balances) return false;
    const fingerprint = kind + JSON.stringify(input);
    const key = this.pending.get(fingerprint) ?? this.newKey();
    this.pending.set(fingerprint, key);
    this.writing = true;
    this.update({ saving: true, notice: '' });
    try {
      await send(key, signal);
      if (signal.aborted) return false;
      this.pending.delete(fingerprint);
      await this.refresh();
      if (signal.aborted) return false;
      const message = kind === 'expense' ? 'Expense saved.' : kind === 'confirmation'
        ? 'Payment confirmed.' : 'Payment recorded. The recipient must confirm it before balances change.';
      this.update({ notice: this.state.balances ? message :
        message + ' Refresh failed. Try refreshing to see current balances.' });
      return true;
    } catch (error) {
      if (signal.aborted) return false;
      if (this.accessDenied(error)) return false;
      const definitive = error instanceof ExpenseRequestError &&
        error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
      if (definitive) this.pending.delete(fingerprint);
      this.update({ notice: definitive ? 'Request rejected. Check the details and try again.' :
        'The result is uncertain. Retry the same details to safely check the request.' });
      return false;
    } finally {
      if (!signal.aborted) {
        this.writing = false;
        this.update({ saving: false });
      }
    }
  }
}
