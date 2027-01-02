import React from 'react';
import { GroupExpenses as Expenses, type ExpenseControls } from '../../../packages/expenses-ui/Expenses';
import type { ExpenseMember } from '../../../packages/expenses-ui/model';
import type { MemberSessionAccess } from '../../../packages/member-ui/session';
import { MoneyLayout } from './MoneyLayout';
import { Dialog } from '../../../packages/browser/ui';
import type { DetailPanelProps } from '../../../packages/member-ui/DetailPanel';

function PaymentDrawer({ title, open, onClose, children }: DetailPanelProps) {
  return <Dialog title={title} open={open} onClose={onClose}><div className="money-detail">{children}</div></Dialog>;
}

const ExpenseHeading = ({ text, amount }: { text: string; amount?: boolean }) => <h3 className={amount ? 'expense-amount' : undefined}>{text}</h3>;

/** Supply the web service origin to the shared expense screen. */
export function GroupExpenses(
  props: ExpenseControls & {
    origin?: string;
    groupId: string;
    members: ExpenseMember[];
    session: MemberSessionAccess;
  },
) {
  return <Expenses {...props} Layout={MoneyLayout} Confirmation={Dialog} PaymentPanel={PaymentDrawer} Heading={ExpenseHeading} origin={import.meta.env.VITE_EXPENSES_ORIGIN ?? props.origin ?? ''} />;
}
