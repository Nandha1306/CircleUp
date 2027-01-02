import { useState } from 'react';
import type { MoneyParts } from '../../../packages/expenses-ui/Expenses';
import { moneyHeadline } from './CircleSummary';

/** Who pays whom: people on a yellow circle, a thicker arrow for a bigger payment. */
function Diagram({ payments, name }: Pick<MoneyParts, 'payments' | 'name'>) {
  const ids = [...new Set(payments.flatMap(payment => [payment.fromUserId, payment.toUserId]))];
  const largest = Math.max(...payments.map(payment => Number(payment.amountMinor)));

  /** Where one person sits on the circle. */
  const point = (id: string) => {
    const angle = (ids.indexOf(id) / ids.length) * 2 * Math.PI - Math.PI / 2;

    return { x: 200 + 150 * Math.cos(angle), y: 200 + 150 * Math.sin(angle) };
  };

  return <svg className="money-diagram" viewBox="0 0 400 400" aria-hidden="true">
    <circle cx="200" cy="200" r="150" fill="#ffcc2f" />
    <defs>
      <marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="14" markerHeight="14" markerUnits="userSpaceOnUse" orient="auto">
        <path d="M0 0 10 5 0 10Z" fill="#17192f" />
      </marker>
    </defs>
    {payments.map(payment => {
      const from = point(payment.fromUserId);
      const to = point(payment.toUserId);
      // Stop the line at the edge of the receiver's dot so the arrow head shows.
      const length = Math.hypot(to.x - from.x, to.y - from.y);

      return <line
        key={payment.fromUserId + '/' + payment.toUserId}
        x1={from.x}
        y1={from.y}
        x2={to.x - ((to.x - from.x) * 32) / length}
        y2={to.y - ((to.y - from.y) * 32) / length}
        stroke="#17192f"
        strokeWidth={2 + (6 * Number(payment.amountMinor)) / largest}
        markerEnd="url(#arrow)"
      />;
    })}
    {ids.map(id => <g key={id}>
      <circle cx={point(id).x} cy={point(id).y} r="30" fill="#fff" stroke="#17192f" strokeWidth="2" />
      <text x={point(id).x} y={point(id).y + 5} textAnchor="middle">{name(id).split(' ')[0].slice(0, 8)}</text>
    </g>)}
  </svg>;
}

/** Web money screen: diagram and balance on top, lists below, adding on its own view. */
export function MoneyLayout(parts: MoneyParts) {
  const { currency, balances, payments, selfId, name } = parts;
  const [adding, setAdding] = useState(false);
  const own = balances.find(row => row.userId === selfId)?.netMinor ?? '0';
  const showDetail = Boolean(parts.detail);

  return <div className="money">
    <div className="money-status">{parts.status}</div>
    {currency && <>
      <div className="money-home" hidden={adding || showDetail}>
        <div>
          {payments.length > 0
            ? <Diagram payments={payments} name={name} />
            : <p>Nothing to settle. You&apos;re all square.</p>}
          <p className="money-note">
            {payments.length === 0
              ? 'Nothing to settle.'
              : payments.length === 1
                ? '1 payment settles everything.'
                : `${payments.length} payments settle everything.`}
          </p>
        </div>
        <div>
          <h3 className="money-headline">{moneyHeadline(currency, own)}</h3>
          <button type="button" onClick={() => setAdding(true)}>Add expense</button>
          <div className="money-list">{parts.settle}</div>
          <div className="money-list">{parts.expenses}</div>
          <div className="money-list">{parts.history}</div>
        </div>
      </div>
      {showDetail && <div className="money-detail">{parts.detail}</div>}
      {/* Kept mounted so a half-typed expense survives a look at the balances. */}
      <div className="money-add" hidden={!adding || showDetail}>
        <button type="button" onClick={() => setAdding(false)}>Back to money</button>
        {parts.add}
      </div>
    </>}
  </div>;
}
