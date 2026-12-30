import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { GroupExpenses } from '../../packages/expenses-ui/Expenses';

// Browser component fixtures only: these identities are not real login credentials.
const members = [
  { userId: 'aaaaaaaa-0000-4000-8000-000000000001', role: 'owner' },
  { userId: 'bbbbbbbb-0000-4000-8000-000000000002', role: 'member' },
];
const controls = {
  Line: ({ text }: { text: string }) => <p>{text}</p>,
  Field: ({ label, value, change, numeric }: {
    label: string; value: string; change(value: string): void; numeric?: boolean;
  }) =>
    <label>{label}<input
      inputMode={numeric ? 'decimal' : undefined}
      value={value}
      onChange={event => change(event.target.value)}
    /></label>,
  Button: ({ label, press, disabled }: { label: string; press(): void; disabled: boolean }) =>
    <button disabled={disabled} onClick={press}>{label}</button>,
};

function Fixture() {
  const [recipient, setRecipient] = useState(false);
  const userId = members[recipient ? 1 : 0].userId;
  const session = React.useMemo(() => ({
    identity: { userId, sessionId: 'fixture-' + userId, email: '', expiresAt: 0 },
    access: async () => 'fixture-' + userId,
  }), [userId]);
  return <>
    <button onClick={() => setRecipient(value => !value)}>Switch fixture account</button>
    <GroupExpenses {...controls} origin="" groupId="00000000-0000-4000-8000-000000000001"
      members={members} session={session} />
  </>;
}

createRoot(document.getElementById('root')!).render(<Fixture />);
