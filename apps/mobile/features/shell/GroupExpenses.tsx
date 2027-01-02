import React from 'react';
import { Text } from 'react-native';
import { colours, Sheet } from './phoneUi';
import type { DetailPanelProps } from '../../../../packages/member-ui/DetailPanel';
import { MoneyLayout } from './MoneyLayout';
import { GroupExpenses as Expenses, type ExpenseControls } from '../../../../packages/expenses-ui/Expenses';
import type { ExpenseMember } from '../../../../packages/expenses-ui/model';
import type { MemberSessionAccess } from '../../../../packages/member-ui/session';

const ExpenseHeading = ({ text, amount }: { text: string; amount?: boolean }) => <Text accessibilityRole="header" style={{ color: colours.navy, fontWeight: '700', fontSize: amount ? 30 : 22 }}>{text}</Text>;

function SettlementSheet({ title, open, onClose, children }: DetailPanelProps) {
  return open ? <Sheet title={title} onClose={onClose}>{children}</Sheet> : null;
}

/** Supply the native service origin to the shared expense screen. */
export function GroupExpenses(
  props: ExpenseControls & {
    origin?: string;
    groupId: string;
    members: ExpenseMember[];
    session: MemberSessionAccess;
  },
) {
  return <Expenses {...props} Layout={MoneyLayout} Confirmation={SettlementSheet} PaymentPanel={SettlementSheet} Heading={ExpenseHeading} origin={process.env.EXPO_PUBLIC_EXPENSES_ORIGIN ?? props.origin ?? ''} />;
}
