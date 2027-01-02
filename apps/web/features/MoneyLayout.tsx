import { useState } from 'react';
import { Dialog } from '../../../packages/browser/ui';
import type { MoneyParts } from '../../../packages/expenses-ui/Expenses';
import { moneyLabel } from '../../../packages/expenses-ui/Expenses';

/** Balance and payments above expenses; the form stays mounted to retain its draft. */
export function MoneyLayout(parts: MoneyParts) {
  const { currency, balances, payments, selfId } = parts;
  const [adding, setAdding] = useState(false);
  const own = balances.find(row => row.userId === selfId)?.netMinor ?? '0';
  const showDetail = Boolean(parts.detail);

  return <div className="money">
    <div className="money-status">{parts.status}</div>
    {currency && <>
      <div className="money-home" hidden={adding || showDetail}>
        <div className="money-balance-card">
          <svg className="money-gauge" viewBox="0 0 240 132" aria-hidden="true">
            <path d="M20 120a100 100 0 0 1 200 0" fill="none" stroke="#e5e8ef" strokeWidth="18" />
            <path d="M20 120a100 100 0 0 1 200 0" fill="none" stroke="#0e1b2d" strokeWidth="18" strokeDasharray="170 315" />
            <path d="M20 120a100 100 0 0 1 200 0" fill="none" stroke="#fc6637" strokeWidth="18" strokeDasharray="53 315" strokeDashoffset="-173" />
          </svg>
          <div className="money-gauge-label"><h3>{moneyLabel(currency, own.replace(/^-/, ''))}</h3>
            <p>{own === '0' ? 'You’re settled up' : own.startsWith('-') ? 'You owe' : 'You get back'}</p></div>
          <p className="money-note">
            {payments.length === 0
              ? 'Nothing to settle.'
              : payments.length === 1
                ? '1 payment settles everything.'
                : `${payments.length} payments settle everything.`}
          </p>
        </div>
        <div className="money-payments">
          <button type="button" onClick={() => setAdding(true)}>Add expense</button>
          <div className="money-list">{parts.settle}</div>
        </div>
        <div className="money-expenses">{parts.expenses}</div>
        <div className="money-history">{parts.history}</div>
      </div>
      {showDetail && (parts.closeDetail ? <Dialog title={parts.detailTitle ?? 'Expense details'} onClose={parts.closeDetail}>
        <div className="money-detail">
          <button type="button" disabled={parts.detailBusy} onClick={parts.closeDetail}>Close expense</button>
          {parts.detail}
        </div>
      </Dialog> : <div className="money-detail">{parts.detail}</div>)}
      {/* Kept mounted so a half-typed expense survives a look at the balances. */}
      <Dialog title="Add expense" open={adding && !showDetail} onClose={() => setAdding(false)}>
        <div className="money-add">
          <button type="button" onClick={() => setAdding(false)}>Back to money</button>
          {parts.add}
        </div>
      </Dialog>
    </>}
  </div>;
}
