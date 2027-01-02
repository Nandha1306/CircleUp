import { useState } from 'react';
import type { ReactNode } from 'react';
import { Family } from '../../../packages/groups-ui/Family';
import type { MemberSessionAccess } from '../../../packages/member-ui/session';
import type { SignInControls } from '../../../packages/member-ui/SignIn';
import { FamilyPanel } from './FamilyPanel';

const RecordCard = ({ children }: { children?: ReactNode }) => <article className="member-record-card">{children}</article>;

/** Parent permissions, requests and payments keep their existing controller and API paths. */
export function FamilyPage({ session, controls, parentLinks }: {
  session: MemberSessionAccess;
  controls: SignInControls;
  parentLinks: ReactNode;
}) {
  const [section, setSection] = useState<'children' | 'payments' | 'links'>('children');
  return <div className="family-page">
    <nav className="account-tabs" aria-label="Family sections">
      {(['children', 'payments', 'links'] as const).map(name => <button type="button" key={name}
        aria-pressed={section === name} onClick={() => setSection(name)}>
        {{ children: 'Children', payments: 'Payments', links: 'Parent links and handover' }[name]}
      </button>)}
    </nav>
    <section hidden={section !== 'links'}>{parentLinks}</section>
    <section hidden={section === 'links'}>
      <Family section={section === 'payments' ? 'payments' : 'children'} Card={RecordCard} Panel={FamilyPanel}
        Button={controls.Button} Line={controls.Line} session={session}
        origin={import.meta.env.VITE_GROUPS_ORIGIN ?? ''}
        notificationsOrigin={import.meta.env.VITE_NOTIFICATIONS_ORIGIN ?? import.meta.env.VITE_GROUPS_ORIGIN ?? ''}
        expensesOrigin={import.meta.env.VITE_EXPENSES_ORIGIN ?? ''} />
    </section>
  </div>;
}
