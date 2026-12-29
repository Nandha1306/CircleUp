import React from 'react';
import { GroupExpenses as Expenses, type ExpenseControls } from '../../../packages/expenses-ui/Expenses';
import type { ExpenseMember } from '../../../packages/expenses-ui/model';
import type { MemberSessionAccess } from '../../../packages/member-ui/session';
import { MoneyLayout } from './MoneyLayout';

/** Supply the web service origin to the shared expense screen. */
export function GroupExpenses(
  props: ExpenseControls & {
    origin?: string;
    groupId: string;
    members: ExpenseMember[];
    session: MemberSessionAccess;
  },
) {
  return <Expenses {...props} Layout={MoneyLayout} origin={import.meta.env.VITE_EXPENSES_ORIGIN ?? props.origin ?? ''} />;
}
